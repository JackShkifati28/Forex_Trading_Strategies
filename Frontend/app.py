"""
Read-only live view of the trading ledger.

Runs as a SEPARATE process from the bot. It opens the SQLite file in
read-only mode and never writes, so nothing it does can affect the bot. The
ledger already runs in WAL mode, which permits concurrent readers while a
writer is active, so no coordination is needed either.

Telegram remains the alerting channel. This deliberately ignores the `sent`
column -- that flag belongs to the notifier, not to a viewer.

Handlers are plain `def`, NOT `async def`. sqlite3 is blocking; a blocking
call inside an async handler stalls the event loop. FastAPI runs sync
handlers in a threadpool, which is the correct behaviour here.
"""

import os
import sqlite3
import threading
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = os.environ.get(
    "LEDGER_DB", str(BASE_DIR.parent / "Logs" / "trading_ledger.db")
)
INDEX_HTML = BASE_DIR / "index.html"

# DB_PATH defaults to <parent of this file>/Logs/trading_ledger.db, which is
# right when the backend folder sits directly inside the repo. If it doesn't,
# set LEDGER_DB to an absolute path instead of editing this.

NY = ZoneInfo("America/New_York")

# The ledger stores timestamps as MM-DD-YYYY HH:MM:SS strings. That format
# does NOT sort lexicographically, so ordering and age have to be computed in
# Python after parsing rather than in SQL.
TS_FORMAT = "%m-%d-%Y %H:%M:%S"

# How far back a deactivated pair still shows as "removed".
REMOVED_WINDOW_HOURS = 48
HISTORY_SCAN_LIMIT = 300

app = FastAPI(title="Forex Ledger", docs_url="/docs")

# The frontend is served from its own origin (a different port), so the
# browser treats every API call as cross-origin and blocks it unless the
# server opts in. Set CORS_ORIGINS to a comma-separated list to override.
#
#   CORS_ORIGINS="http://localhost:5173,http://100.x.y.z:3000"
#
# Do NOT use "*" -- this API is read-only but it still exposes your positions,
# and a wildcard lets any page you visit read it once the port is reachable.
CORS_ORIGINS = [
    o.strip() for o in os.environ.get(
        "CORS_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000,"
        "http://localhost:5173,http://127.0.0.1:5173,"
        "http://localhost:8080,http://127.0.0.1:8080",
    ).split(",") if o.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["GET"],
    allow_headers=["*"],
)

# One connection per worker thread. sqlite3 connections are not shareable
# across threads, and FastAPI's threadpool means handlers run on several.
_local = threading.local()


def get_connection() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        uri = f"file:{DB_PATH}?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=5.0)
        conn.row_factory = sqlite3.Row
        _local.conn = conn
    return conn


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

def table_columns(conn, table) -> set:
    """
    The divergence columns only exist after the bot has started once and run
    its migration. The UI must not 500 in the meantime -- it reads whatever
    columns are actually present and reports the gap instead.
    """
    try:
        return {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
    except sqlite3.Error:
        return set()


def clean_signal(raw) -> str:
    """Enum values reach the DB as 'SignalState.BUY'."""
    return str(raw or "").replace("SignalState.", "")


def parse_ts(raw):
    if not raw:
        return None
    try:
        return datetime.strptime(str(raw), TS_FORMAT).replace(tzinfo=NY)
    except ValueError:
        return None


def humanize(dt, now):
    if dt is None:
        return "unknown"
    seconds = (now - dt).total_seconds()
    if seconds < 0:
        return "just now"
    if seconds < 3600:
        return f"{int(seconds // 60)}m ago"
    if seconds < 86400:
        return f"{int(seconds // 3600)}h ago"
    return f"{int(seconds // 86400)}d ago"


def age_minutes(dt, now):
    """Numeric age, so the client can sort without re-parsing strings."""
    if dt is None:
        return 10 ** 9
    return max(0, int((now - dt).total_seconds() // 60))


# ---------------------------------------------------------------------------
# routes
# ---------------------------------------------------------------------------

@app.get("/api/ledger")
def ledger():
    now = datetime.now(NY)
    warnings = []

    try:
        conn = get_connection()
    except sqlite3.Error as e:
        return JSONResponse(
            {"error": f"cannot open {DB_PATH}: {e}", "rows": [], "active_count": 0,
             "generated_at": now.strftime("%H:%M:%S")},
            status_code=503,
        )

    cols = table_columns(conn, "alerts")
    if not cols:
        return JSONResponse(
            {"error": "no 'alerts' table -- wrong database file?", "rows": [],
             "active_count": 0, "generated_at": now.strftime("%H:%M:%S")},
            status_code=503,
        )

    has_div = "divergence_h4" in cols and "divergence_w" in cols
    if not has_div:
        warnings.append(
            "divergence columns missing -- start the bot once, or run: "
            "python -c \"from Core.ledger import AlertLedger; AlertLedger()\""
        )

    has_anti = "anti_h4" in cols and "anti_w" in cols
    div_select = ("divergence_h4, divergence_w, " if has_div
                  else "NULL AS divergence_h4, NULL AS divergence_w, ")
    anti_select = ("anti_h4, anti_w, " if has_anti
                   else "NULL AS anti_h4, NULL AS anti_w, ")

    try:
        active_rows = conn.execute(
            "SELECT pair, signal, montly_trend, weekly_trend, "
            + div_select + anti_select + "timestamp FROM alerts"
        ).fetchall()
    except sqlite3.Error as e:
        return JSONResponse(
            {"error": f"query failed: {e}", "rows": [], "active_count": 0,
             "generated_at": now.strftime("%H:%M:%S")},
            status_code=503,
        )

    active = []
    for row in active_rows:
        dt = parse_ts(row["timestamp"])
        active.append({
            "pair": row["pair"],
            "signal": clean_signal(row["signal"]),
            "monthly": row["montly_trend"],
            "weekly": row["weekly_trend"],
            "div_h4": row["divergence_h4"],
            "div_w": row["divergence_w"],
            "anti_h4": row["anti_h4"],
            "anti_w": row["anti_w"],
            "timestamp": row["timestamp"],
            "age": humanize(dt, now),
            "age_minutes": age_minutes(dt, now),
        })

    active_pairs = {r["pair"] for r in active_rows}

    # Recently deactivated pairs. deactivated_at is the same unsortable
    # string format, so scan recent ids and filter in Python.
    hist_cols = table_columns(conn, "signal_history")
    hist_div = "divergence_h4" in hist_cols and "divergence_w" in hist_cols
    hist_select = ("divergence_h4, divergence_w, " if hist_div
                   else "NULL AS divergence_h4, NULL AS divergence_w, ")
    try:
        history_rows = conn.execute(
            "SELECT pair, signal, montly_trend, weekly_trend, "
            + hist_select + "deactivated_at "
            "FROM signal_history ORDER BY id DESC LIMIT ?",
            (HISTORY_SCAN_LIMIT,),
        ).fetchall()
    except sqlite3.Error:
        history_rows = []

    removed = []
    seen = set()
    for row in history_rows:
        pair = row["pair"]
        if pair in active_pairs or pair in seen:
            continue
        dt = parse_ts(row["deactivated_at"])
        mins = age_minutes(dt, now)
        if mins > REMOVED_WINDOW_HOURS * 60:
            continue
        seen.add(pair)
        removed.append({
            "pair": pair,
            "signal": clean_signal(row["signal"]),
            "monthly": row["montly_trend"],
            "weekly": row["weekly_trend"],
            "div_h4": row["divergence_h4"],
            "div_w": row["divergence_w"],
            "anti_h4": None, "anti_w": None,
            "timestamp": row["deactivated_at"],
            "age": humanize(dt, now),
            "age_minutes": mins,
            "removed": True,
        })

    active.sort(key=lambda r: r["age_minutes"])
    removed.sort(key=lambda r: r["age_minutes"])

    return {
        "generated_at": now.strftime("%H:%M:%S"),
        "active_count": len(active),
        "rows": active + removed,
        "warning": " | ".join(warnings) if warnings else None,
    }


@app.get("/api/health")
def health():
    try:
        conn = get_connection()
        n = conn.execute("SELECT COUNT(*) FROM alerts").fetchone()[0]
        return {"ok": True, "db": DB_PATH, "active_signals": n}
    except sqlite3.Error as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=503)


@app.get("/", response_class=HTMLResponse)
def index():
    if not INDEX_HTML.exists():
        return HTMLResponse("<p>index.html not found</p>", status_code=500)
    return HTMLResponse(INDEX_HTML.read_text(encoding="utf-8"))