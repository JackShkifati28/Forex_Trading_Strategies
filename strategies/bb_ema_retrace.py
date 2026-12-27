"""
Bollinger / EMA Retrace strategy.

Chart: Bollinger Bands (30, 2) + 20 EMA. Nothing else.

SELL: price touches (wick) the upper band, then a candle CLOSES below the
      20 EMA. The signal stays active until price touches the lower band,
      at which point it is too late and the signal is removed.
BUY:  mirror image — touch lower band, close above 20 EMA, active until
      price touches the upper band.

Monthly filter: a signal only goes to the ledger when the monthly slow
stochastic (7, 10, 3) on the last CLOSED monthly candle points the same way
(%K above %D -> BUY, %K below %D -> SELL). If the monthly turns against a
signal that is already in the ledger, the signal is removed.

Only completed candles are evaluated. Runs on H4 for the "4H Retrace" channel.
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

# Monthly stochastic filter (TradingView "Stoch 7, 10, 3")
STOCH_LENGTH = 7        # %K lookback
STOCH_SMOOTH_K = 10     # %K smoothing
STOCH_D = 3             # %D smoothing
MONTHLY_CANDLES = 60    # needs ~18 closed months of warm-up; 60 leaves room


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


def monthly_stoch(df: pd.DataFrame) -> Optional[tuple]:
    """(%K, %D) on the last closed monthly candle, or None without enough history."""
    if "Complete" in df.columns:
        df = df[df["Complete"]]
    df = Indicator.stochastic_kd(df, STOCH_LENGTH, STOCH_SMOOTH_K, STOCH_D)
    df = df.dropna(subset=["STOCH_K", "STOCH_D"])
    if df.empty:
        return None
    return float(df["STOCH_K"].iloc[-1]), float(df["STOCH_D"].iloc[-1])


def direction_from_stoch(kd: Optional[tuple]) -> Optional[str]:
    """%K > %D -> "BUY", %K < %D -> "SELL", otherwise None."""
    if kd is None:
        return None
    k, d = kd
    if k > d:
        return "BUY"
    if k < d:
        return "SELL"
    return None


def monthly_direction(df: pd.DataFrame) -> Optional[str]:
    """
    "BUY" if %K > %D on the last closed monthly candle, "SELL" if %K < %D,
    None if there is not enough history or %K == %D.
    """
    return direction_from_stoch(monthly_stoch(df))


class BBEmaRetrace(BaseStrategy):
    log_tag = "Retrace"  # tells strategies apart in the shared per-pair log

    def __init__(self, pair, api_client, notifier, ledger, timeframe="H4"):
        super().__init__(pair, api_client, notifier, ledger)
        self.timeframe = timeframe
        self.last_processed_candle = None
        self.state = RetraceState()
        self.monthly_trend: Optional[str] = None
        self.monthly_kd: Optional[tuple] = None

    def _filtered_active(self) -> Optional[ActiveSignal]:
        """The strategy's signal, but only if the monthly stochastic agrees with it."""
        a = self.state.active
        if a is not None and a.signal == self.monthly_trend:
            return a
        return None

    def _evaluate(self, df: pd.DataFrame) -> RetraceState:
        return evaluate(df)

    def _latest_complete_time(self):
        df = self.fetch_candles(self.timeframe, PROBE_CANDLES)
        if df is None or df.empty:
            return None
        done = df[df["Complete"]]
        return None if done.empty else done["Date"].iloc[-1]

    def _sync_ledger(self):
        active = self._filtered_active()
        stored = self.ledger.get_active_signal(self.pair)

        # Stored signal is gone or replaced by a different one -> archive it.
        if stored and (active is None or stored["signal_time"] != active.signal_time):
            setup_still_active = (
                self.state.active is not None
                and self.state.active.signal_time == stored["signal_time"]
            )
            if setup_still_active:
                # The setup is still valid; the monthly stochastic turned against it.
                self.ledger.deactivate_signal(self.pair)
                reason = f"monthly stochastic now {self.monthly_trend}"
            else:
                self.ledger.deactivate_signal(self.pair, override_time=self.state.last_invalidated_at)
                reason = "opposite band touched"
            self.log(
                f"[{self.timeframe} {self.log_tag}] Removed {stored['signal']} "
                f"(from {stored['signal_time']}): {reason}"
            )

        if active is not None:
            self.ledger.update_status(
                self.pair, active.signal, active.touch_time, active.signal_time, active.price,
                monthly_trend=self.monthly_trend,
            )
            if not stored or stored["signal_time"] != active.signal_time:
                self.log(f"[{self.timeframe} {self.log_tag}] New {active.signal} signal at {active.signal_time}")
        elif self.state.active is not None:
            self.log(
                f"[{self.timeframe} {self.log_tag}] {self.state.active.signal} at {self.state.active.signal_time} "
                f"held back: monthly stochastic is {self.monthly_trend}"
            )

    def run_cycle(self):
        try:
            latest = self._latest_complete_time()
            if latest is None:
                self.log(f"[{self.timeframe} {self.log_tag}] No candle data this cycle.")
                return
            if latest == self.last_processed_candle:
                return  # no new closed candle since last evaluation

            df = self.fetch_candles(self.timeframe, HISTORY_CANDLES)
            if df is None or df.empty:
                return

            # Monthly filter. On a failed fetch skip the cycle (without marking
            # the candle processed) so it is retried next cycle.
            df_m = self.fetch_candles("M", MONTHLY_CANDLES)
            if df_m is None or df_m.empty:
                self.log(f"[{self.timeframe} {self.log_tag}] No monthly data this cycle; will retry.")
                return

            self.monthly_kd = monthly_stoch(df_m)
            self.monthly_trend = direction_from_stoch(self.monthly_kd)
            self.state = self._evaluate(df)
            self._sync_ledger()
            self.last_processed_candle = latest

            a = self.state.active
            self.log(
                f"[{self.timeframe} {self.log_tag}] Evaluated close {format_oanda_time(latest)} | "
                f"Active: {a.signal if a else 'NONE'} | Monthly: {self.monthly_trend} | "
                f"Armed: {self.state.armed}"
            )
        except Exception as e:
            self.log(f"[{self.timeframe} {self.log_tag}] CRITICAL ERROR in run_cycle: {e}")
