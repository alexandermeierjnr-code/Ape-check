// Ape Check. Node 18+, no dependencies.
const http = require('http');
const fs = require('fs');
const path = require('path');
const F = require('./lib/forecast');

try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m) process.env[m[1]] ||= m[2];
  }
} catch {}

const KEY = process.env.COINGECKO_API_KEY;
const PRO = process.env.COINGECKO_PLAN === 'analyst';
const BASE = PRO ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
const NET = '/onchain/networks/solana';
const HOURLY_LIMIT = 1000; // about 41 days of hourly candles
const MIN_FORECAST_CANDLES = 48; // need at least 2 days of hourly closes for a volatility estimate
// Horizons are in days; past lookbacks are the same as the forecast horizons.
const HORIZONS = [{ label: '24 hours', days: 1 }, { label: '7 days', days: 7 }, { label: '30 days', days: 30 }];

async function cg(url) {
  const r = await fetch(BASE + url, {
    headers: { [PRO ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: KEY || '' },
  });
  if (!r.ok) throw new Error(r.status === 404 ? 'Token not found on Solana.' : `CoinGecko returned error ${r.status}.`);
  return r.json();
}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

const SOL = 'So11111111111111111111111111111111111111112';
// Asks Jupiter whether the token can be sold for SOL. Only an explicit "no route" answer counts as bad.
async function sellCheck(mint, decimals, price, amount) {
  const units = Math.floor((amount / price) * 10 ** decimals);
  if (!Number.isFinite(units) || units < 1) return 'unknown';
  try {
    const r = await fetch(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${mint}&outputMint=${SOL}&amount=${BigInt(units)}&slippageBps=500`, { signal: AbortSignal.timeout(7000) });
    const b = await r.json().catch(() => ({}));
    if (r.ok && Number(b.outAmount) > 0) return 'ok';
    if (r.status === 400 && /route|tradable/i.test(`${b.errorCode || ''} ${b.error || ''}`)) return 'none';
  } catch {}
  return 'unknown';
}

const cache = new Map(); // protects the free API quota: same check within 3 minutes is reused
async function analyseCached(address, amount) {
  const k = address + '|' + amount, hit = cache.get(k);
  if (hit && Date.now() - hit.t < 180000) return hit.v;
  const v = await analyse(address, amount);
  cache.set(k, { t: Date.now(), v });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return v;
}

async function analyse(address, amount) {
  const token = await cg(`${NET}/tokens/${address}?include=top_pools`);
  const pool = (token.included || []).find((x) => x.type === 'pool');
  if (!pool) throw new Error('No trading pool found for this token.');
  const poolAddr = pool.attributes.address;
  const [sellRoute, info, ohlcv] = await Promise.all([
    sellCheck(address, num(token.data.attributes.decimals), num(token.data.attributes.price_usd), amount),
    cg(`${NET}/tokens/${address}/info`),
    cg(`${NET}/pools/${poolAddr}/ohlcv/hour?limit=${HOURLY_LIMIT}&currency=usd&token=${address}`),
  ]);
  const t = token.data.attributes;
  const i = info.data.attributes;
  const price = num(t.price_usd);
  if (!price) throw new Error('No current price for this token.');

  const candles = ohlcv.data.attributes.ohlcv_list; // [ts, open, high, low, close, volume]
  const now = Math.floor(Date.now() / 1000);
  const oldest = candles.length ? Math.min(...candles.map((c) => c[0])) : null;

  const past = HORIZONS.map(({ label, days }) => {
    const r = F.pastValue(candles, amount, price, now, days);
    const reason = r.value === null
      ? (oldest === null || oldest > now - days * F.DAY ? 'Pool is younger than this period.' : 'No candle close for this time.')
      : null;
    return { label, value: r.value, change: r.change, reason };
  });

  const liquidity = num(pool.attributes.reserve_in_usd);
  const scenarios = [['5x', 5], ['2x', 2], ['Down 50%', 0.5], ['Down 90%', 0.1]].map(([label, m]) => ({
    label, paper: amount * m, estimate: F.cashOutEstimate(amount * m, liquidity),
  }));

  // Forecast: zero-drift lognormal model fitted to recent hourly volatility.
  const closesAsc = candles.slice().sort((a, b) => a[0] - b[0]).map((c) => c[4]);
  const sigmaHourly = closesAsc.length >= MIN_FORECAST_CANDLES ? F.hourlyVolatility(closesAsc) : null;
  const forecast = {
    sigmaHourly,
    horizons: sigmaHourly
      ? F.forecastPosition(price, amount, sigmaHourly, [{ label: '7 days', days: 7 }, { label: '30 days', days: 30 }])
      : null,
    candlesUsed: closesAsc.length,
    note: sigmaHourly
      ? 'Zero-drift model fitted to recent hourly volatility. Real tokens have fat tails, so extreme moves are more likely than shown.'
      : `Not enough price history (need ${MIN_FORECAST_CANDLES} hourly candles, have ${closesAsc.length}).`,
  };

  const top10 = num(i.holders?.distribution_percentage?.top_10);
  const score = num(i.gt_score);
  const flags = [];
  const unknown = [];
  const check = (value, name, bad, text) => {
    if (value === null || value === undefined || value === 'unknown') unknown.push(name);
    else if (bad) flags.push(text);
  };
  check(i.mint_authority, 'mint authority', i.mint_authority === 'yes', 'The creator can still mint more tokens.');
  check(i.freeze_authority, 'freeze authority', i.freeze_authority === 'yes', 'Your tokens can be frozen.');
  check(i.is_honeypot, 'honeypot test', i.is_honeypot === true || i.is_honeypot === 'yes', 'Flagged as a honeypot: you may not be able to sell.');
  check(top10, 'holder spread', top10 > 40, `Top 10 holders own ${top10?.toFixed(1)}% of supply.`);
  check(liquidity, 'liquidity', liquidity < 50000, `Thin liquidity: $${Math.round(liquidity).toLocaleString('en-US')} in the main pool.`);
  check(score, 'GT score', score < 50, `Low GeckoTerminal trust score: ${score?.toFixed(0)}/100.`);

  const createdMs = Date.parse(pool.attributes.pool_created_at);
  const poolAgeHours = isNaN(createdMs) ? null : (Date.now() - createdMs) / 3.6e6;
  const rug = F.rugRisk({
    sellRoute,    mintAuthority: i.mint_authority, freezeAuthority: i.freeze_authority, honeypot: i.is_honeypot,
    top10, liquidity, gtScore: score, poolAgeHours,
  });

  return {
    rug, honeypot: rug.honeypot, sell: sellRoute, address,
    chart: F.downsample(candles.slice().sort((a, b) => a[0] - b[0]).slice(-720).map((c) => [c[0], c[4]]), 120),
    name: t.name, symbol: t.symbol, price, liquidity, amount,
    verdict: F.finalVerdict(F.verdict(flags, unknown), rug), flags, unknown, past, scenarios, forecast,
    source: `https://www.geckoterminal.com/solana/pools/${poolAddr}`,
    checkedAt: new Date().toISOString(),
  };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
  if (url.pathname === '/') return send(200, 'text/html; charset=utf-8', fs.readFileSync(path.join(__dirname, 'index.html')));
  if (url.pathname === '/health') return send(200, 'text/plain', 'ok');
  if (url.pathname !== '/api/check') return send(404, 'text/plain', 'Not found');
  const address = url.searchParams.get('address') || '';
  const amount = Number(url.searchParams.get('amount'));
  try {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) throw new Error('Enter a valid Solana token address.');
    if (!(amount > 0 && amount <= 1e9)) throw new Error('Enter an amount above 0.');
    send(200, 'application/json', JSON.stringify(await analyseCached(address, amount)));
  } catch (e) {
    send(400, 'application/json', JSON.stringify({ error: e.message }));
  }
}).listen(process.env.PORT || 3000, () => console.log(`Running on port ${process.env.PORT || 3000}`));
