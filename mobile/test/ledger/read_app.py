import sqlite3, json
c = sqlite3.connect("file:/var/lib/forex-app/app.db?mode=ro", uri=True)
print(json.dumps({"signals": [json.loads(r[0]) for r in c.execute("SELECT v FROM docs WHERE kind='signal'")]}))
