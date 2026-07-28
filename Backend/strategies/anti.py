from strategies.base_strategy import BaseStrategy
from Core.indicator import Indicator
from datetime import datetime
from zoneinfo import ZoneInfo
from enum import Enum, auto
import numpy as np


class AntiSignal(Enum):
    NONE = auto()
    BUY = auto()
    SHORT = auto()


# ---------------------------------------------------------------------------
# CONFIG
# ---------------------------------------------------------------------------
# The Anti is a CONTINUATION signal, not divergence. The slow line (%D for
# stochastic, the histogram's side of zero for MACD) sets the trend; the fast
# line hooking back in that direction is the trigger.
#
# Linda Raschke's canonical settings: Stoch Anti = (7,10,4), MACD = 3/10/16 SMA.
LBR_STOCH_K = 7
LBR_STOCH_D = 10
LBR_STOCH_SMOOTH = 4

LBR_MACD_FAST = 3
LBR_MACD_SLOW = 10
LBR_MACD_SIGNAL = 16
# Flag: True = true LBR (SMA), False = EMA. Kept here so it can differ from
# the divergence MACD, which has its own flag in stoch_bollinger.
LBR_MACD_SMA = True

# Which timeframes to scan. Oanda granularity codes.
ANTI_TIMEFRAMES = ["H4", "W"]

# Candles per fetch. Needs indicator warmup plus a couple of bars for slopes.
ANTI_COUNT = 120


class LBR_Anti(BaseStrategy):
    """
    Independent scanner: fires when EITHER the stochastic OR the MACD produces
    an Anti hook, on any configured timeframe. Writes to the same ledger via a
    distinct pseudo-pair key so it never collides with the Bollinger signal.
    """

    def __init__(self, pair, api_client, notifier, ledger):
        super().__init__(pair, api_client, notifier, ledger)
        # Remember the last AGREED direction per timeframe, so Telegram alerts
        # fire on the transition only, not every cycle the hook persists.
        self._last_agreed = {}

    # ------------------------------------------------------------------
    def _format_oanda_time(self, raw_time):
        try:
            time_str = str(raw_time)
            clean = time_str.split(".")[0].replace("T", " ").replace("Z", "")
            utc = datetime.strptime(clean, "%Y-%m-%d %H:%M:%S").replace(tzinfo=ZoneInfo("UTC"))
            return utc.astimezone(ZoneInfo("America/New_York")).strftime("%m-%d-%Y %H:%M:%S")
        except Exception:
            return datetime.now(ZoneInfo("America/New_York")).strftime("%m-%d-%Y %H:%M:%S")

    # ------------------------------------------------------------------
    # engines
    # ------------------------------------------------------------------

    def _stoch_anti(self, df):
        """
        %D trending + %K hooking back toward it = Anti.
          BUY : %D rising, %K slope flips from <=0 to >0
          SHORT: %D falling, %K slope flips from >=0 to <0
        Uses the last two CLOSED bars (iloc[-2], iloc[-3]) so an unclosed live
        candle can't create a hook that vanishes.
        """
        df = Indicator.stocastic(df, length=LBR_STOCH_K, d=LBR_STOCH_D, k=LBR_STOCH_SMOOTH)
        kcol = f"STOCHk_{LBR_STOCH_K}_{LBR_STOCH_D}_{LBR_STOCH_SMOOTH}"
        dcol = f"STOCHd_{LBR_STOCH_K}_{LBR_STOCH_D}_{LBR_STOCH_SMOOTH}"
        if kcol not in df.columns or len(df) < 4:
            return AntiSignal.NONE, None

        k = df[kcol].to_numpy(float)
        d = df[dcol].to_numpy(float)
        k_slope_now = k[-2] - k[-3]
        k_slope_prev = k[-3] - k[-4]
        d_slope_now = d[-2] - d[-3]

        hook_up = k_slope_now > 0 and k_slope_prev <= 0
        hook_down = k_slope_now < 0 and k_slope_prev >= 0

        if d_slope_now > 0 and hook_up:
            return AntiSignal.BUY, self._format_oanda_time(df['Date'].iloc[-2])
        if d_slope_now < 0 and hook_down:
            return AntiSignal.SHORT, self._format_oanda_time(df['Date'].iloc[-2])
        return AntiSignal.NONE, None

    def _macd_anti(self, df):
        """
        Histogram on its trend side of zero + hooking back toward zero's trend.
          BUY : hist > 0 and hist slope flips from <=0 to >0
          SHORT: hist < 0 and hist slope flips from >=0 to <0
        """
        mode = "sma" if LBR_MACD_SMA else None
        df = Indicator.Macd(df, fast=LBR_MACD_FAST, slow=LBR_MACD_SLOW,
                            length=LBR_MACD_SIGNAL, mamode=mode)
        hcol = f"MACDh_{LBR_MACD_FAST}_{LBR_MACD_SLOW}_{LBR_MACD_SIGNAL}"
        if hcol not in df.columns or len(df) < 4:
            return AntiSignal.NONE, None

        h = df[hcol].to_numpy(float)
        slope_now = h[-2] - h[-3]
        slope_prev = h[-3] - h[-4]

        hook_up = slope_now > 0 and slope_prev <= 0
        hook_down = slope_now < 0 and slope_prev >= 0

        if h[-2] > 0 and hook_up:
            return AntiSignal.BUY, self._format_oanda_time(df['Date'].iloc[-2])
        if h[-2] < 0 and hook_down:
            return AntiSignal.SHORT, self._format_oanda_time(df['Date'].iloc[-2])
        return AntiSignal.NONE, None

    # ------------------------------------------------------------------
    @staticmethod
    def _to_str(signal):
        """Ledger stores 'BUY' / 'SHORT' / None -- never the enum."""
        if signal == AntiSignal.BUY:
            return "BUY"
        if signal == AntiSignal.SHORT:
            return "SHORT"
        return None

    def run_cycle(self):
        try:
            # tf -> (stoch_signal, macd_signal), each independent
            results = {}

            for tf in ANTI_TIMEFRAMES:
                df = self.fetch_candles(tf, ANTI_COUNT)
                if df is None:
                    self.log(f"{self.pair} Anti: {tf} fetch failed, skipping.")
                    results[tf] = (AntiSignal.NONE, AntiSignal.NONE)
                    continue

                s_sig, s_time = self._stoch_anti(df.copy())
                m_sig, m_time = self._macd_anti(df.copy())
                results[tf] = (s_sig, m_sig)

                # Log each engine's transition to the per-pair file. No Telegram
                # push -- the Anti is surfaced only as dots in the batched ledger.
                for name, sig, when in (("STOCH", s_sig, s_time), ("MACD", m_sig, m_time)):
                    prev = self._last_agreed.get((tf, name), AntiSignal.NONE)
                    if sig != prev and sig != AntiSignal.NONE:
                        self.log(f"Anti {name} {sig.name} | {tf} | {when}")
                    self._last_agreed[(tf, name)] = sig

            s_h4, m_h4 = results.get("H4", (AntiSignal.NONE, AntiSignal.NONE))
            s_w, m_w = results.get("W", (AntiSignal.NONE, AntiSignal.NONE))

            # No-op if the pair has no active Bollinger row (update_anti never
            # inserts) -- the Anti decorates an existing row, never creates one.
            self.ledger.update_anti(
                self.pair,
                anti_stoch_h4=self._to_str(s_h4),
                anti_stoch_w=self._to_str(s_w),
                anti_macd_h4=self._to_str(m_h4),
                anti_macd_w=self._to_str(m_w),
            )

        except Exception as e:
            self.log(f"CRITICAL ERROR in Anti run_cycle: {e}")