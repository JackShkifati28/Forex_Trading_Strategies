"""
Bollinger / EMA Retrace strategy.

Chart: Bollinger Bands (30, 2) + 20 EMA. Nothing else.

SELL: price touches (wick) the upper band, then a candle CLOSES below the
      20 EMA. The signal stays active until price touches the lower band,
      at which point it is too late and the signal is removed.
BUY:  mirror image — touch lower band, close above 20 EMA, active until
      price touches the upper band.

Only completed candles are evaluated. Runs independently per timeframe
(H4 -> "4H Retrace" channel, D -> "Daily Retrace" channel).
"""
from dataclasses import dataclass
from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

import pandas as pd

from Core.indicator import Indicator
from strategies.base_strategy import BaseStrategy

BB_LENGTH = 30
BB_STD = 2
EMA_LENGTH = 20
HISTORY_CANDLES = 500   # replay window; band touches reset state, so this converges fast
PROBE_CANDLES = 3       # cheap per-cycle fetch to detect a newly closed candle


def format_oanda_time(raw_time) -> str:
    """Oanda RFC3339 UTC timestamp -> 'MM-DD-YYYY HH:MM:SS' New York time."""
    clean = str(raw_time).split(".")[0].replace("T", " ").replace("Z", "")
    utc_dt = datetime.strptime(clean, "%Y-%m-%d %H:%M:%S").replace(tzinfo=ZoneInfo("UTC"))
    return utc_dt.astimezone(ZoneInfo("America/New_York")).strftime("%m-%d-%Y %H:%M:%S")


@dataclass
class ActiveSignal:
    signal: str          # "BUY" | "SELL"
    touch_time: str      # candle that touched the band
    signal_time: str     # candle that closed across the EMA
    price: float         # close of the signal candle


@dataclass
class RetraceState:
    active: Optional[ActiveSignal] = None
    armed: Optional[str] = None             # "UPPER" | "LOWER" — band touched, waiting for EMA close
    armed_time: Optional[str] = None
    last_invalidated_at: Optional[str] = None


def evaluate(df: pd.DataFrame) -> RetraceState:
    """
    Replay completed candles oldest -> newest and return the final state.
    Pure function: no I/O, deterministic for a given candle window.
    """
    if "Complete" in df.columns:
        df = df[df["Complete"]]
    df = Indicator.bollinger_ema(df, BB_LENGTH, BB_STD, EMA_LENGTH)
    df = df.dropna(subset=["BB_UPPER", "BB_LOWER", "EMA"])

    st = RetraceState()
    for row in df.itertuples(index=False):
        t = format_oanda_time(row.Date)
        touched_upper = row.High >= row.BB_UPPER
        touched_lower = row.Low <= row.BB_LOWER

        # 1. Invalidation: price reached the opposite band -> too late.
        if st.active is not None:
            if (st.active.signal == "SELL" and touched_lower) or (
                st.active.signal == "BUY" and touched_upper
            ):
                st.active = None
                st.last_invalidated_at = t

        # 2. Arm on a band touch. A candle spanning both bands is ambiguous: disarm.
        if touched_upper and touched_lower:
            st.armed, st.armed_time = None, None
            continue
        if touched_upper:
            st.armed, st.armed_time = "UPPER", t
        elif touched_lower:
            st.armed, st.armed_time = "LOWER", t

        # 3. Trigger on a close across the EMA (same candle as the touch counts).
        if st.armed == "UPPER" and row.Close < row.EMA:
            if st.active is None or st.active.signal != "SELL":
                st.active = ActiveSignal("SELL", st.armed_time, t, float(row.Close))
            st.armed, st.armed_time = None, None
        elif st.armed == "LOWER" and row.Close > row.EMA:
            if st.active is None or st.active.signal != "BUY":
                st.active = ActiveSignal("BUY", st.armed_time, t, float(row.Close))
            st.armed, st.armed_time = None, None

    return st


class BBEmaRetrace(BaseStrategy):

    def __init__(self, pair, api_client, notifier, ledger, timeframe="H4"):
        super().__init__(pair, api_client, notifier, ledger)
        self.timeframe = timeframe
        self.last_processed_candle = None
        self.state = RetraceState()

    def _latest_complete_time(self):
        df = self.fetch_candles(self.timeframe, PROBE_CANDLES)
        if df is None or df.empty:
            return None
        done = df[df["Complete"]]
        return None if done.empty else done["Date"].iloc[-1]

    def _sync_ledger(self):
        active = self.state.active
        stored = self.ledger.get_active_signal(self.pair)

        # Stored signal is gone or replaced by a different one -> archive it.
        if stored and (active is None or stored["signal_time"] != active.signal_time):
            self.ledger.deactivate_signal(self.pair, override_time=self.state.last_invalidated_at)
            self.log(f"[{self.timeframe}] Removed {stored['signal']} (from {stored['signal_time']})")

        if active is not None:
            self.ledger.update_status(
                self.pair, active.signal, active.touch_time, active.signal_time, active.price
            )
            if not stored or stored["signal_time"] != active.signal_time:
                self.log(f"[{self.timeframe}] New {active.signal} signal at {active.signal_time}")

    def run_cycle(self):
        try:
            latest = self._latest_complete_time()
            if latest is None:
                self.log(f"[{self.timeframe}] No candle data this cycle.")
                return
            if latest == self.last_processed_candle:
                return  # no new closed candle since last evaluation

            df = self.fetch_candles(self.timeframe, HISTORY_CANDLES)
            if df is None or df.empty:
                return

            self.state = evaluate(df)
            self._sync_ledger()
            self.last_processed_candle = latest

            a = self.state.active
            self.log(
                f"[{self.timeframe}] Evaluated close {format_oanda_time(latest)} | "
                f"Active: {a.signal if a else 'NONE'} | Armed: {self.state.armed}"
            )
        except Exception as e:
            self.log(f"[{self.timeframe}] CRITICAL ERROR in run_cycle: {e}")
