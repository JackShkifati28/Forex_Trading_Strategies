import sqlite3
from datetime import datetime

from Core.ledger import AlertLedger


MONTHLY_LABELS = {"BUY": "STOCH UP 📈", "SELL": "STOCH DOWN 📉"}


class RetraceLedger(AlertLedger):
    """
    Ledger for the Bollinger strategies (EMA retrace and band touch).

    One instance (and one DB file) per channel, so EUR_USD can be SELL on
    one and BUY on the other at the same time without colliding. Reuses
    AlertLedger's connection handling, locking, has_updates() and
    mark_pairs_as_sent(); only the schema and message format differ.

    show_ema_close=False drops the "EMA close" line for strategies without an EMA.
    """

    def __init__(self, db_path: str, title: str, show_ema_close: bool = True):
        self.show_ema_close = show_ema_close
        self.title = title
        super().__init__(db_path=db_path)

    # -------------------------------------------------------------------------
    # SCHEMA
    # -------------------------------------------------------------------------

    def _bootstrap(self):
        self._execute_many_writes([
            ("""
                CREATE TABLE IF NOT EXISTS alerts (
                    pair TEXT PRIMARY KEY,
                    signal TEXT,
                    touch_time TEXT,
                    signal_time TEXT,
                    price REAL,
                    sent INTEGER DEFAULT 0
                )
            """, ()),
            ("""
                CREATE TABLE IF NOT EXISTS signal_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    pair TEXT,
                    signal TEXT,
                    touch_time TEXT,
                    signal_time TEXT,
                    price REAL,
                    deactivated_at TEXT,
                    UNIQUE(pair, signal_time)
                )
            """, ()),
            ("CREATE INDEX IF NOT EXISTS idx_history_pair ON signal_history(pair)", ()),
        ])
        # Monthly stochastic columns, added to DBs created before they existed.
        with self._lock:
            conn = self._get_connection()
            cols = {row[1] for row in conn.execute("PRAGMA table_info(alerts)").fetchall()}
            if "monthly_trend" not in cols:
                conn.execute("ALTER TABLE alerts ADD COLUMN monthly_trend TEXT")
            conn.commit()

    # -------------------------------------------------------------------------
    # WRITES
    # -------------------------------------------------------------------------

    def update_status(
        self, pair: str, signal: str, touch_time: str, signal_time: str, price: float,
        monthly_trend: str = None,
    ):
        """
        Upsert the active signal for a pair. The row is only re-flagged as
        unsent when the signal is genuinely new (different direction or a
        different trigger candle) — re-asserting the same signal after a
        restart does not re-alert Telegram.
        """
        query = """
            INSERT INTO alerts (pair, signal, touch_time, signal_time, price, monthly_trend, sent)
            VALUES (?, ?, ?, ?, ?, ?, 0)
            ON CONFLICT(pair) DO UPDATE SET
                sent = CASE
                    WHEN excluded.signal != alerts.signal
                      OR excluded.signal_time != alerts.signal_time
                    THEN 0 ELSE alerts.sent END,
                signal = excluded.signal,
                touch_time = excluded.touch_time,
                signal_time = excluded.signal_time,
                price = excluded.price,
                monthly_trend = excluded.monthly_trend
        """
        self._execute_write(
            query,
            (pair, signal, touch_time, signal_time, price, monthly_trend),
            raise_on_error=True,
        )

    def deactivate_signal(self, pair: str, override_time: str = None):
        now_str = override_time or datetime.now(self.tz).strftime("%m-%d-%Y %H:%M:%S")
        with self._lock:
            conn = self._get_connection()
            try:
                row = conn.execute(
                    "SELECT signal, touch_time, signal_time, price FROM alerts WHERE pair = ?",
                    (pair,),
                ).fetchone()
                if row:
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO signal_history
                            (pair, signal, touch_time, signal_time, price, deactivated_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (pair, row[0], row[1], row[2], row[3], now_str),
                    )
                    conn.execute("DELETE FROM alerts WHERE pair = ?", (pair,))
                    conn.commit()
            except sqlite3.Error as e:
                self.log.error(f"SQL Error in deactivate_signal: {e} | pair={pair}")
                try:
                    conn.rollback()
                except Exception:
                    pass
                raise

    def clear_monthly_data(self):
        self._execute_many_writes([
            ("DELETE FROM alerts", ()),
            ("DELETE FROM signal_history", ()),
            ("DELETE FROM sqlite_sequence WHERE name='signal_history'", ()),
        ])

    # -------------------------------------------------------------------------
    # READS
    # -------------------------------------------------------------------------

    def get_active_signal(self, pair: str) -> dict | None:
        with self._lock:
            conn = self._get_connection()
            row = conn.execute(
                "SELECT signal, touch_time, signal_time, price, sent FROM alerts WHERE pair = ?",
                (pair,),
            ).fetchone()
        if not row:
            return None
        return {
            "signal": row[0],
            "touch_time": row[1],
            "signal_time": row[2],
            "price": row[3],
            "sent": row[4],
        }

    def get_ledger_with_history(self) -> tuple[str, list[str]]:
        with self._lock:
            conn = self._get_connection()
            active_rows = conn.execute(
                "SELECT pair, signal, touch_time, signal_time, price, sent, monthly_trend "
                "FROM alerts ORDER BY pair ASC"
            ).fetchall()
            self._last_ledger = {row[0] for row in active_rows}
            removed_pairs = set(self._removed_pairs)

        included_pairs = [row[0] for row in active_rows]
        ny = datetime.now(self.tz)

        msg = f"📊 *{self.title}*\n"
        msg += f"Date: {ny.date():%m-%d-%Y} \n"
        msg += f"Time: {ny.time():%H:%M:%S} \n\n"
        msg += f"🟢 *ACTIVE SIGNALS ({len(active_rows)})*\n\n"

        if not active_rows:
            msg += "_No active signals._\n\n"
        else:
            for i, (pair, signal, touch_time, signal_time, price, sent, monthly) in enumerate(active_rows, start=1):
                arrow = "BUY 🟢" if signal == "BUY" else "SELL 🔴"
                tag = "🔶" if sent == 0 else "🔷"
                new = " Newly Added!" if sent == 0 else ""
                msg += f"{tag} ({i}). *{pair}*{new}\n"
                msg += f"  ├ Signal: {arrow}\n"
                if monthly in MONTHLY_LABELS:
                    msg += f"  ├ Monthly Direction: {MONTHLY_LABELS[monthly]}\n"
                msg += f"  ├ Band touch: {touch_time}\n"
                if self.show_ema_close:
                    msg += f"  ├ EMA close: {signal_time}\n"
                msg += f"  └ Close: {price}\n\n"

        msg += "─" * 15 + "\n\n"
        msg += "⚪️ *REMOVED FROM LAST LEDGER*\n\n"
        if not removed_pairs:
            msg += "No Signals Removed from last ledger"
        else:
            for rp in sorted(removed_pairs):
                msg += f"❌ *{rp}*\n"

        return msg, included_pairs
