# Ape Check
Paste a Solana token and an amount. Get a verdict, a honeypot check, a rug-pull risk score, past values, rough cash-out figures, a price chart and a forecast range.

## Features
- Verdict, never softer than the honeypot or rug-pull result.
- Honeypot check: CoinGecko's honeypot flag plus a Jupiter sell-route test.
- Rug-pull risk score (0 to 100) built from visible warning signs: honeypot, no sell route, mint and freeze authority, holder concentration, pool liquidity, trust score and pool age.
- Past values (24h, 7d, 30d), rough cash-out scenarios, and a 7 and 30 day forecast range.
- Price chart, recent checks (saved in your browser), copy summary, and compare two tokens.

## Run locally
1. Install Node 18 or newer.
2. Copy `.env.example` to `.env` and set `COINGECKO_API_KEY`. Use `COINGECKO_PLAN=demo` for a Demo key, or `analyst` for a paid key.
3. `npm start`, then open http://localhost:3000
4. `npm test` runs the maths and rules tests. They make no network calls.

## Deploy (Render, Railway, Fly and similar)
- Build command: none. Start command: `npm start`. No dependencies to install.
- Set environment variables in the host's dashboard: `COINGECKO_API_KEY` and `COINGECKO_PLAN`. Do not upload `.env` or commit it.
- The server uses the `PORT` the host provides. `/health` returns `ok` for health checks.
- Results are cached for 3 minutes per token and amount to protect the API quota. The Demo plan is rate limited, so a busy public site may need a paid plan.

## Data and limits
- CoinGecko onchain endpoints: token, top pool, token info, hourly pool OHLCV. Jupiter quote API: sell route.
- The honeypot check is a data check plus a route lookup, not a live sell transaction. "Not flagged" does not guarantee you can sell. If Jupiter cannot be reached the sell test shows "could not be run" and is never treated as a pass.
- The rug-pull score counts known warning signs. It does not predict what will happen. Point values are judgment calls, in `rugRisk` in `lib/forecast.js`.
- Forecast: zero drift, hourly volatility from the last 1000 closes, 10th to 90th percentile range. Fat tails are not modelled, so extreme moves are understated.
- Cash-out figures are rough estimates, not quotes. Not financial advice.
- The Phantom button is display only and never signs or sends anything.
