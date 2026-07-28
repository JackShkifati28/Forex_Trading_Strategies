import numpy as np
from scipy.signal import find_peaks # type: ignore


class Divergence:
    """
    Stateless. Every call recomputes from the frame it is given, so there is
    no running state to reconcile after a restart.

    Pivots come from find_peaks with a prominence threshold. Prominence is how
    far you must descend from a peak before you could climb to a higher one,
    which is what correctly ignores a one bar pause inside a long rally.
    """

    REG_BULL = "REG_BULL"
    HID_BULL = "HID_BULL"
    REG_BEAR = "REG_BEAR"
    HID_BEAR = "HID_BEAR"

    @staticmethod
    def macd_column(fast=3, slow=10, length=16):
        """pandas_ta names the MACD line MACD_{fast}_{slow}_{signal}."""
        return f"MACD_{fast}_{slow}_{length}"

    @staticmethod
    def atr(df, length=14):
        """Wilder true range, rolling mean. Used to scale the prominence."""
        high = df['High'].astype(float)
        low = df['Low'].astype(float)
        prev_close = df['Close'].astype(float).shift(1)

        tr = np.maximum(
            high - low,
            np.maximum((high - prev_close).abs(), (low - prev_close).abs())
        )
        return tr.rolling(length).mean()

    @staticmethod
    def closed_only(df):
        """
        Drop the candle that is still forming. Oanda tells us directly with
        the Complete flag, so we use it instead of assuming the last row is
        open. Falls back to dropping the last row if the column is missing.
        """
        if 'Complete' in df.columns:
            return df[df['Complete'] == True]
        return df.iloc[:-1]

    @staticmethod
    def compare(prev_price, curr_price, prev_macd, curr_macd, is_peak):
        """
        Price and MACD must move in OPPOSITE directions. Same direction is a
        normal healthy move and gets thrown away.

            peaks    price HH + macd LH -> REG_BEAR
                     price LH + macd HH -> HID_BEAR
            valleys  price LL + macd HL -> REG_BULL
                     price HL + macd LL -> HID_BULL
        """
        price_up = curr_price > prev_price
        price_down = curr_price < prev_price
        macd_up = curr_macd > prev_macd
        macd_down = curr_macd < prev_macd

        if is_peak:
            if price_up and macd_down:
                return Divergence.REG_BEAR
            if price_down and macd_up:
                return Divergence.HID_BEAR
            return None

        if price_down and macd_up:
            return Divergence.REG_BULL
        if price_up and macd_down:
            return Divergence.HID_BULL
        return None

    @staticmethod
    def scan(df, idx, price_col, macd_col, is_peak, min_bars_apart, require_zero_side):
        """Compare the newest pivot against the one before it."""
        if len(idx) < 2:
            return None

        curr = idx[-1]
        prev = idx[-2]

        # Two pivots too close together are usually the same swing.
        if curr - prev < min_bars_apart:
            return None

        curr_price = float(df[price_col].iloc[curr])
        prev_price = float(df[price_col].iloc[prev])
        curr_macd = float(df[macd_col].iloc[curr])
        prev_macd = float(df[macd_col].iloc[prev])

        # Both peaks above zero, both valleys below. Stops us comparing a peak
        # that formed in an uptrend against one that formed in a downtrend.
        if require_zero_side:
            if is_peak and not (curr_macd > 0 and prev_macd > 0):
                return None
            if not is_peak and not (curr_macd < 0 and prev_macd < 0):
                return None

        return Divergence.compare(prev_price, curr_price, prev_macd, curr_macd, is_peak)

    @staticmethod
    def find(df, macd_col, atr_mult=0.5, edge=3, min_bars_apart=3, require_zero_side=True):
        """
        Returns (bullish, bearish, n_peaks, n_valleys).

        edge  -- pivots this close to the right hand end are ignored. Without
                 it a peak near the end shows up today and vanishes tomorrow
                 as new candles arrive, which is repainting. edge IS the lag,
                 stated out loud.
        """
        if df is None or len(df) < 5:
            return None, None, 0, 0

        df = Divergence.closed_only(df)

        if macd_col not in df.columns or len(df) < 5:
            return None, None, 0, 0

        atr_series = Divergence.atr(df).dropna()
        if atr_series.empty:
            return None, None, 0, 0

        # Scale to volatility so one setting works on EUR_USD and USD_JPY.
        prominence = float(atr_series.iloc[-1]) * atr_mult
        if prominence <= 0:
            return None, None, 0, 0

        highs = df['High'].to_numpy(dtype=float)
        lows = df['Low'].to_numpy(dtype=float)

        peaks, _ = find_peaks(highs, prominence=prominence)
        valleys, _ = find_peaks(-lows, prominence=prominence)

        cutoff = len(df) - edge
        peaks = peaks[peaks < cutoff]
        valleys = valleys[valleys < cutoff]

        bearish = Divergence.scan(df, peaks, 'High', macd_col, True,
                                  min_bars_apart, require_zero_side)
        bullish = Divergence.scan(df, valleys, 'Low', macd_col, False,
                                  min_bars_apart, require_zero_side)

        return bullish, bearish, len(peaks), len(valleys)

    @staticmethod
    def pick(direction, bullish, bearish):
        """
        A BUY fires at the lower band, so the pivot in play is a valley and
        only the bullish reading says anything about it. Mirror for SHORT.
        """
        if direction == "BUY":
            return bullish
        if direction == "SHORT":
            return bearish
        return None