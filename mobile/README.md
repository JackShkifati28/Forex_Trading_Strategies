# Forex Alerts app

A phone app for building forex strategies, watching them live, backtesting them, and seeing on a chart why each signal triggered.

| Tab | What it does |
| --- | --- |
| Live | Signals as cards. Tap one for the chart, each condition with its values, and how it ended. Journal, alert settings and monitoring health are here too |
| Views | Saved layouts of several strategy windows |
| Strategies | Build from 76 indicators on any timeframe, combine strategies, keep versions |
| Backtest | Test on history with each pair's own spread, slippage and an unseen period, and compare up to three runs |
| Chart | Candles with any indicators. Tap a candle to turn what happened there into an alert |

Live monitoring and backtesting are separate, and both run the same engine. A backtest never sends alerts, and going live never needs a backtest. Editing a live strategy makes a new version, and the live one keeps running until you switch.

## How it fits together

- `shared/` is the engine: indicators, rules, signals, backtests, and what the app can ask for. The server and the app both use it.
- `server/` fetches OANDA candles, checks live strategies every minute, sends alerts, and stores everything in one SQLite file. The OANDA token stays here. The app never sees it.
- `src/` is the app (Expo and React Native). It runs as a Home Screen web app and can also be built as a native app.
- `test/` has the tests, including one that replays the Telegram bot's own Python rules and compares every candle.

## Try it without an account

```sh
npm ci && npm run build
cd server && npm ci
SAMPLE=1 APP_CODE=choose-a-long-code npm start
```

Open http://localhost:8080 and type the code. Prices are made up. `npm run demo` builds the same app as one page that needs no server.

## Run it on OANDA prices

You need Node 22.18 or newer.

1. `npm ci && npm run build`
2. `cd server && npm ci && cp .env.example .env`, then fill in `.env`
3. `npm start`

Or with Docker: `docker build -t forex-app .` then `docker run -p 8080:8080 -v forex-data:/data --env-file server/.env forex-app`. Docker reads everything after `=`, so remove the comments from `.env` first.

Keep the data folder: it holds strategies, signals, the journal and the notification keys.

### On the Google Cloud machine that runs the bot

`scripts/release.sh` builds the app and pushes it to the `app-build` branch. On the machine, `deploy/setup.sh NAME` installs it beside the bot with its own user, a memory and processor cap, and an https address through Caddy. Run it again to update. `deploy/remove.sh` takes it off. The bot is not changed or restarted by either.

## Put it on an iPhone

Notifications need an https address and iOS 16.4 or newer.

1. Host the server somewhere that stays on and gives it an https address.
2. Open that address in Safari, tap Share, then Add to Home Screen.
3. Open the app from the Home Screen and type the access code.
4. Go to Live, Details, Turn on phone alerts, then Send a test alert.

A native build needs a paid Apple developer account and an EAS project ID in `app.json`.

## Checks

```sh
npm test                               # engine, server, alerts, access code
npm run typecheck
python3 test/bot_parity.py             # run from the repository root as mobile/test/bot_parity.py; needs pandas
```

## Good to know

- One person uses one server. Everyone with the access code sees and changes the same things.
- Prices are OANDA mid prices and signals use closed candles only. When a stop and a target are both reached within one candle, the stop counts.
- Alerts are a convenience, not a guarantee. A phone, its network or Apple's service can delay one.
- Past results do not predict future ones. This is not financial advice.
