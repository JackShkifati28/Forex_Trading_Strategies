import sqlite3, json
out = {}
for name, f in (("4H Retrace", "retrace_4h.db"), ("Forex-Band-touch 4H", "band_touch_4h.db")):
    c = sqlite3.connect(f"file:/opt/forex/Logs/{f}?mode=ro", uri=True)
    out[name] = {"active": c.execute("SELECT pair, signal, touch_time, signal_time, price, sent, monthly_trend FROM alerts").fetchall(),
                 "history": c.execute("SELECT pair, signal, touch_time, signal_time, price, deactivated_at FROM signal_history ORDER BY id DESC LIMIT 400").fetchall()}
print(json.dumps(out))
