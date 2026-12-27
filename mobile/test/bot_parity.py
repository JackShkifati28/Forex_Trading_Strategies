"""Checks the app's engine against the Telegram bot's own code, candle by candle.

Usage, from the repo root:  python mobile/test/bot_parity.py [candles.json]
Without a file it uses sample prices.
"""
import json, os, subprocess, sys
import pandas as pd
sys.path.insert(0, os.getcwd())
from strategies.band_touch import evaluate_touch
from strategies.bb_ema_retrace import HISTORY_CANDLES, direction_from_stoch, evaluate, monthly_stoch

here = os.path.dirname(__file__)
dump = json.loads(subprocess.run(["node", "--no-warnings", os.path.join(here, "parity_dump.ts"), *sys.argv[1:]], check=True, capture_output=True, text=True).stdout)

def frame(b):
    return pd.DataFrame({"Date": pd.to_datetime(b["t"], unit="ms").strftime("%Y-%m-%dT%H:%M:%S.000000000Z"), "Open": b["o"], "High": b["h"], "Low": b["l"], "Close": b["c"], "Volume": b["v"], "Complete": True})

total = wrong = signals = 0
for item in dump:
    h4, month, closes, month_closes = frame(item["h4"]), frame(item["m"]), item["h4"]["x"], item["m"]["x"]
    for name, rule in (("4H Retrace", evaluate), ("Forex-Band-touch 4H", evaluate_touch)):
        app, last = item["app"][name], None
        for k, i in enumerate(range(len(closes) - len(app), len(closes))):
            state = rule(h4.iloc[max(0, i + 1 - HISTORY_CANDLES): i + 1])
            done = sum(1 for x in month_closes if x <= closes[i])
            trend = direction_from_stoch(monthly_stoch(month.iloc[max(0, done - 59): done]))
            bot = state.active.signal if state.active and state.active.signal == trend else None
            total += 1
            signals += bot is not None and bot != last
            last = bot
            if bot != app[k]:
                wrong += 1
                if wrong < 6:
                    print("differs", item["pair"], name, h4["Date"].iloc[i], "bot", bot, "app", app[k])
print(f"{total} candles compared, {signals} bot signals, {wrong} differences")
sys.exit(1 if wrong else 0)
