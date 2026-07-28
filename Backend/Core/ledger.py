import sqlite3
import os
import threading
import logging
from datetime import datetime
from zoneinfo import ZoneInfo

# Presentation-only label map. Deliberately NOT imported from
# strategies.divergence: Core must not depend on strategies, or the layering
# inverts and you can no longer test the ledger without the strategy stack.
DIV_LABELS = {
    "REG_BULL": "Regular Bullish",
    "HID_BULL": "Hidden Bullish",
    "REG_BEAR": "Regular Bearish",
    "HID_BEAR": "Hidden Bearish",
}


class AlertLedger:
    def __init__(self, db_path="Logs/trading_ledger.db"):
        os.makedirs(os.path.dirname(db_path), exist_ok=True)
        self.db_path = db_path
        self.tz = ZoneInfo("America/New_York")

        self._last_ledger: set = set()
        self._removed_pairs: set = set()

        self._lock = threading.Lock()

        self.log = logging.getLogger("Ledger")

        if not any(getattr(h, "_ledger_error_handler", False) for h in self.log.handlers):
            err_handler = logging.FileHandler("Logs/database_errors.log")
            err_handler.setLevel(logging.ERROR)
            err_handler.setFormatter(
                logging.Formatter("%(asctime)s - %(levelname)s - %(message)s")
            )
            err_handler._ledger_error_handler = True
            self.log.addHandler(err_handler)

        self._local = threading.local()
        self._bootstrap()
        self._migrate()

    # -------------------------------------------------------------------------
    # CONNECTION MANAGEMENT
    # -------------------------------------------------------------------------

    def _get_connection(self) -> sqlite3.Connection:
        if not hasattr(self._local, "conn") or self._local.conn is None:
            conn = sqlite3.connect(self.db_path, timeout=30.0, check_same_thread=False)
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            conn.execute("PRAGMA wal_autocheckpoint=1000")
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA busy_timeout=10000")
            self._local.conn = conn
        return self._local.conn

    # -------------------------------------------------------------------------
    # CORE WRITE HELPERS
    # -------------------------------------------------------------------------

    def _execute_write(self, query: str, params: tuple = (), raise_on_error: bool = False):
        with self._lock:
            conn = self._get_connection()
            try:
                conn.execute(query, params)
                conn.commit()
            except sqlite3.Error as e:
                self.log.error(f"SQL Error: {e} | Query: {query[:80]} | Params: {params}")
                try:
                    conn.rollback()
                except Exception:
                    pass
                if raise_on_error:
                    raise

    def _execute_many_writes(self, operations: list[tuple]):
        with self._lock:
            conn = self._get_connection()
            try:
                for query, params in operations:
                    conn.execute(query, params)
                conn.commit()
            except sqlite3.Error as e:
                self.log.error(f"SQL Error in batch write: {e}")
                try:
                    conn.rollback()
                except Exception:
                    pass
                raise

    # -------------------------------------------------------------------------
    # SCHEMA
    # -------------------------------------------------------------------------

    def _bootstrap(self):
        self._execute_many_writes([
            ("""
                CREATE TABLE IF NOT EXISTS alerts (
                    pair TEXT PRIMARY KEY,
                    signal TEXT,
                    montly_trend TEXT,
                    weekly_trend TEXT,
                    divergence_h4 TEXT,
                    divergence_w TEXT,
                    anti_stoch_h4 TEXT,
                    anti_stoch_w TEXT,
                    anti_macd_h4 TEXT,
                    anti_macd_w TEXT,
                    timestamp TEXT,
                    sent INTEGER DEFAULT 0
                )
            """, ()),
            ("""
                CREATE TABLE IF NOT EXISTS signal_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    pair TEXT,
                    signal TEXT,
                    montly_trend TEXT,
                    weekly_trend TEXT,
                    divergence_h4 TEXT,
                    divergence_w TEXT,
                    anti_stoch_h4 TEXT,
                    anti_stoch_w TEXT,
                    anti_macd_h4 TEXT,
                    anti_macd_w TEXT,
                    activated_at TEXT,
                    deactivated_at TEXT,
                    UNIQUE(pair, activated_at)
                )
            """, ()),
            ("CREATE INDEX IF NOT EXISTS idx_history_pair ON signal_history(pair)", ()),
        ])

    def _migrate(self):
        """
        Adds the divergence columns to an EXISTING database. CREATE TABLE IF
        NOT EXISTS above is a no-op on a db that already has these tables, so
        without this an upgraded deployment would keep the old schema and
        every insert would fail on the missing column.
        """
        with self._lock:
            conn = self._get_connection()
            for table in ("alerts", "signal_history"):
                try:
                    existing = {
                        row[1] for row in
                        conn.execute(f"PRAGMA table_info({table})").fetchall()
                    }
                    for col in ("divergence_h4", "divergence_w",
                                "anti_stoch_h4", "anti_stoch_w",
                                "anti_macd_h4", "anti_macd_w"):
                        if col not in existing:
                            conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} TEXT")
                            self.log.info(f"Migration: added {table}.{col}")
                    conn.commit()
                except sqlite3.Error as e:
                    self.log.error(f"Migration failed on {table}: {e}")
                    raise

    # -------------------------------------------------------------------------
    # WRITE OPERATIONS
    # -------------------------------------------------------------------------

    def clear_monthly_data(self):
        self._execute_many_writes([
            ("DELETE FROM alerts", ()),
            ("DELETE FROM signal_history", ()),
            ("DELETE FROM sqlite_sequence WHERE name='signal_history'", ()),
        ])
        with self._lock:
            conn = self._get_connection()
            try:
                conn.isolation_level = None
                conn.execute("VACUUM")
                conn.isolation_level = ""
            except sqlite3.Error as e:
                self.log.error(f"SQL Error during VACUUM: {e}")
        self.log.info("Monthly Reset Complete.")

    def update_status(self, pair: str, signal, montly_trend: str, weekly_trend: str,
                      divergence_h4: str = None, divergence_w: str = None,
                      override_time: str = None):
        now_str = override_time or datetime.now(self.tz).strftime("%m-%d-%Y %H:%M:%S")

        # sent resets when the signal changes OR when either divergence field
        # changes, so a signal that later gains divergence confirmation gets
        # re-transmitted instead of sitting silently in the table.
        query = """
            INSERT INTO alerts
                (pair, signal, montly_trend, weekly_trend,
                 divergence_h4, divergence_w, timestamp, sent)
            VALUES (?, ?, ?, ?, ?, ?, ?, 0)
            ON CONFLICT(pair) DO UPDATE SET
                sent = CASE
                    WHEN excluded.signal != alerts.signal
                      OR IFNULL(excluded.divergence_h4, '') != IFNULL(alerts.divergence_h4, '')
                      OR IFNULL(excluded.divergence_w,  '') != IFNULL(alerts.divergence_w,  '')
                    THEN 0 ELSE alerts.sent END,
                signal        = excluded.signal,
                montly_trend  = excluded.montly_trend,
                weekly_trend  = excluded.weekly_trend,
                divergence_h4 = excluded.divergence_h4,
                divergence_w  = excluded.divergence_w,
                timestamp     = excluded.timestamp
        """
        self._execute_write(
            query,
            (pair, str(signal), montly_trend, weekly_trend,
             divergence_h4, divergence_w, now_str),
            raise_on_error=True,
        )

    def deactivate_signal(self, pair: str, override_time: str = None):
        now_str = override_time or datetime.now(self.tz).strftime("%m-%d-%Y %H:%M:%S")

        with self._lock:
            conn = self._get_connection()
            try:
                row = conn.execute(
                    "SELECT signal, montly_trend, weekly_trend, divergence_h4, "
                    "divergence_w, anti_stoch_h4, anti_stoch_w, "
                    "anti_macd_h4, anti_macd_w, timestamp "
                    "FROM alerts WHERE pair = ?",
                    (pair,),
                ).fetchone()

                if row:
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO signal_history
                            (pair, signal, montly_trend, weekly_trend,
                             divergence_h4, divergence_w,
                             anti_stoch_h4, anti_stoch_w, anti_macd_h4, anti_macd_w,
                             activated_at, deactivated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (pair, row[0], row[1], row[2], row[3], row[4],
                         row[5], row[6], row[7], row[8], row[9], now_str),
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

    def update_anti(self, pair: str,
                    anti_stoch_h4: str = None, anti_stoch_w: str = None,
                    anti_macd_h4: str = None, anti_macd_w: str = None):
        """
        Update the three Anti columns on an EXISTING alerts row.

        Deliberately does NOT insert. The Anti is shown as an extra line on a
        pair that already has a Bollinger signal; if a pair has no active
        signal there is no row to decorate, and we do not want the Anti to
        create phantom pairs in the ledger.

        Also deliberately does NOT touch `sent`. That flag tracks whether the
        Bollinger signal has been sent to Telegram; the Anti has its own
        transition-based alerting in the strategy and must not re-trigger the
        Bollinger notification.
        """
        self._execute_write(
            """
            UPDATE alerts
               SET anti_stoch_h4 = ?, anti_stoch_w = ?,
                   anti_macd_h4 = ?, anti_macd_w = ?
             WHERE pair = ?
            """,
            (anti_stoch_h4, anti_stoch_w, anti_macd_h4, anti_macd_w, pair),
            raise_on_error=False,
        )

    def mark_pairs_as_sent(self, pairs: list[str]):
        if not pairs:
            return
        with self._lock:
            conn = self._get_connection()
            try:
                placeholders = ",".join("?" * len(pairs))
                conn.execute(
                    f"UPDATE alerts SET sent = 1 WHERE pair IN ({placeholders})",
                    tuple(pairs),
                )
                conn.commit()
            except sqlite3.Error as e:
                self.log.error(f"SQL Error in mark_pairs_as_sent: {e}")
                raise

    def mark_all_as_sent(self):
        self._execute_write("UPDATE alerts SET sent = 1", raise_on_error=True)

    # -------------------------------------------------------------------------
    # READ OPERATIONS
    # -------------------------------------------------------------------------

    def get_active_signal(self, pair: str) -> dict | None:
        with self._lock:
            conn = self._get_connection()
            row = conn.execute(
                "SELECT signal, montly_trend, weekly_trend, divergence_h4, "
                "divergence_w, anti_stoch_h4, anti_stoch_w, "
                "anti_macd_h4, anti_macd_w, timestamp, sent "
                "FROM alerts WHERE pair = ?",
                (pair,),
            ).fetchone()
        if not row:
            return None
        return {
            "signal": row[0],
            "monthly_trend": row[1],
            "weekly_trend": row[2],
            "divergence_h4": row[3],
            "divergence_w": row[4],
            "anti_stoch_h4": row[5],
            "anti_stoch_w": row[6],
            "anti_macd_h4": row[7],
            "anti_macd_w": row[8],
            "timestamp": row[9],
            "sent": row[10],
        }

    def has_updates(self) -> bool:
        with self._lock:
            conn = self._get_connection()
            unsent_count = conn.execute(
                "SELECT COUNT(*) FROM alerts WHERE sent = 0"
            ).fetchone()[0]

            current_pairs = {
                row[0] for row in conn.execute("SELECT pair FROM alerts").fetchall()
            }
            self._removed_pairs = self._last_ledger - current_pairs

        return unsent_count > 0 or len(self._removed_pairs) > 0

    # -------------------------------------------------------------------------
    # RENDERING
    # -------------------------------------------------------------------------

    @staticmethod
    def _trend_icon(raw):
        if raw == "BUY":
            return "STOCH UP 🟢"
        if raw == "SHORT":
            return "STOCH DOWN 🔴"
        return raw

    @staticmethod
    def _div_icon(raw):
        if not raw:
            return "None"
        label = DIV_LABELS.get(raw, raw)
        arrow = "🟢" if raw.endswith("BULL") else "🔴"
        return f"{label} {arrow}"

    @staticmethod
    def _anti_dot(raw):
        """One dot per timeframe. Only lights when both engines agreed."""
        if raw == "BUY":
            return "🟢"
        if raw == "SHORT":
            return "🔴"
        return "⚪️"

    def _anti_lines(self, s_h4, s_w, m_h4, m_w):
        return (f"  ├ Anti-Stoch: 4H {self._anti_dot(s_h4)} W {self._anti_dot(s_w)}\n"
                f"  ├ Anti-MACD: 4H {self._anti_dot(m_h4)} W {self._anti_dot(m_w)}\n")

    def get_ledger_with_history(self) -> tuple[str, list[str]]:
        with self._lock:
            conn = self._get_connection()
            active_rows = conn.execute(
                "SELECT pair, signal, montly_trend, weekly_trend, "
                "divergence_h4, divergence_w, "
                "anti_stoch_h4, anti_stoch_w, anti_macd_h4, anti_macd_w, "
                "timestamp, sent "
                "FROM alerts ORDER BY pair ASC"
            ).fetchall()

            current_pairs = {row[0] for row in active_rows}
            self._last_ledger = current_pairs
            removed_pairs = set(self._removed_pairs)

        included_pairs = [row[0] for row in active_rows]
        n = len(active_rows)
        ny = datetime.now(self.tz)

        msg = "📊 *Quantitative Ledger Update*\n"
        msg += f"Date: {ny.date():%m-%d-%Y} \n"
        msg += f"Time: {ny.time():%H:%M:%S} \n\n"
        msg += f"🟢 *ACTIVE SIGNALS ({n})*\n\n"

        if not active_rows:
            msg += "_No active signals._\n\n"
        else:
            for i, row in enumerate(active_rows, start=1):
                (pair, signal_raw, monthly_raw, weekly_raw,
                 div_h4, div_w, a_s_h4, a_s_w, a_m_h4, a_m_w,
                 time_val, sent_status) = row

                if sent_status == 0:
                    msg += f"🔶 ({i}). *{pair}* Newly Added! \n"
                else:
                    msg += f"🔷 ({i}). *{pair}*\n"

                msg += f"  ├ Monthly: {self._trend_icon(monthly_raw)}\n"
                msg += f"  ├ Weekly: {self._trend_icon(weekly_raw)}\n"
                msg += f"  ├ Anti-Dev Stoc W: {self._div_icon(a_s_w)}\n"
                msg += f"  ├ Anti-Dev Stoc 4H: {self._div_icon(a_s_h4)}\n"
                msg += f"  ├ Anti-Dev Macd W: {self._div_icon(a_m_w)}\n"
                msg += f"  ├ Anti-Dev Macd 4H: {self._div_icon(a_m_h4)}\n"
                msg += f"  └ Ts: {time_val}\n\n"

        msg += "─" * 15 + "\n\n"
        msg += "⚪️ *REMOVED FROM LAST LEDGER*\n\n"
        if not removed_pairs:
            msg += "No Signals Removed from last ledger"
        else:
            for rp in removed_pairs:
                msg += f"❌ *{rp}*\n"

        return msg, included_pairs