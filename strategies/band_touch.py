"""
Bollinger band touch strategy ("Forex-Band-touch 4H" channel).

Chart: Bollinger Bands (30, 2) on 4-hour candles. No EMA.

SELL: a candle's wick touches the upper band.
BUY:  a candle's wick touches the lower band.

A signal stays active until price touches the opposite band. Further touches of
the same band keep the original signal, so they do not alert again. A candle
that touches both bands is ambiguous: it ends the active signal and starts none.

The monthly stochastic filter, ledger syncing and candle handling are shared
with the EMA strategy (see bb_ema_retrace.py).
"""
import pandas as pd

from Core.indicator import Indicator
from strategies.bb_ema_retrace import (
    BB_LENGTH,
    BB_STD,
    ActiveSignal,
    BBEmaRetrace,
    RetraceState,
    format_oanda_time,
)


def evaluate_touch(df: pd.DataFrame) -> RetraceState:
    """
    Replay completed candles oldest -> newest and return the final state.
    Pure function: no I/O, deterministic for a given candle window.
    """
    if "Complete" in df.columns:
        df = df[df["Complete"]]
    df = Indicator.bollinger_ema(df, BB_LENGTH, BB_STD)  # EMA column is not used
    df = df.dropna(subset=["BB_UPPER", "BB_LOWER"])

    st = RetraceState()
    for row in df.itertuples(index=False):
        touched_upper = row.High >= row.BB_UPPER
        touched_lower = row.Low <= row.BB_LOWER
        if not (touched_upper or touched_lower):
            continue

        t = format_oanda_time(row.Date)
        if touched_upper and touched_lower:
            signal = None
        else:
            signal = "SELL" if touched_upper else "BUY"

        if st.active is not None:
            if st.active.signal == signal:
                continue
            st.active = None
            st.last_invalidated_at = t
        if signal is not None:
            st.active = ActiveSignal(signal, t, t, float(row.Close))

    return st


class BandTouch(BBEmaRetrace):
    log_tag = "Band touch"

    def _evaluate(self, df: pd.DataFrame) -> RetraceState:
        return evaluate_touch(df)
