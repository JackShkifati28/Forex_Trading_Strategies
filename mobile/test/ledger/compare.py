import json, sys
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
bot, app = json.load(open(sys.argv[1])), json.load(open(sys.argv[2]))
ms = lambda s: int(datetime.strptime(s, "%m-%d-%Y %H:%M:%S").replace(tzinfo=ZoneInfo("America/New_York")).timestamp() * 1000)
ny = lambda t: datetime.fromtimestamp(t / 1000, ZoneInfo("America/New_York")).strftime("%b %d %H:%M")
side = {1: "BUY", -1: "SELL", 0: "ALERT"}
for name in bot:
    mine = [s for s in app["signals"] if s["name"] == name]
    act = {s["t"]["pair"]: s["t"] for s in mine if s["t"]["out"] is None}; b = {r[0]: r for r in bot[name]["active"]}
    # the bot stores the candle's opening time; the app may store its close, four hours later
    same, diff = [], []
    for p in sorted(set(act) & set(b)):
        t, r = act[p], b[p]; gap = (t["at"] - ms(r[3])) / 36e5; ok = side[t["s"]] == r[1] and 0 <= gap <= 4 and abs(t["en"] - r[4]) < 1e-9
        (same if ok else diff).append((p, side[t["s"]], ny(t["at"]), t["en"], "| bot", r[1], r[3], r[4], "gap h", gap))
    print(f"\n== {name}: bot active {len(b)}, app active {len(act)}, identical {len(same)}"); print("time gaps seen:", sorted({x[-1] for x in same + diff}))
    for x in diff: print("  differs", *x)
    for p in sorted(set(b) - set(act)): print("  bot only", p, *b[p][1:], "| app ended:", [(side[s["t"]["s"]], ny(s["t"]["at"]), ny(s["t"]["out"]), s["t"]["why"]) for s in mine if s["t"]["pair"] == p])
    for p in sorted(set(act) - set(b)): print("  app only", p, side[act[p]["s"]], ny(act[p]["at"]), act[p]["en"], "| bot history:", [(r[1], r[3], r[5]) for r in bot[name]["history"] if r[0] == p][:3])
    print("  app ended:"); 
    for s in sorted((s for s in mine if s["t"]["out"]), key=lambda s: s["t"]["out"]): t = s["t"]; print("   ", t["pair"], side[t["s"]], ny(t["at"]), "ended", ny(t["out"]), t["why"], "| bot history:", [(r[1], r[3], r[5]) for r in bot[name]["history"] if r[0] == t["pair"]][:2])
    print("  bot history, latest 25:"); [print("   ", *r) for r in bot[name]["history"][:25]]
