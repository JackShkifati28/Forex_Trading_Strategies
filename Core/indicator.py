
# pandas_ta is imported lazily: only the legacy Stoch-Bollinger strategy needs it,
# and it is hard to install on newer Python versions.

class Indicator:

    @staticmethod
    def stocastic(df, length = 14, d =3, k= 3):
        import pandas_ta  # noqa: F401  (registers df.ta)
        df.ta.stoch(high=df['High'], low=df['Low'], close=df['Close'], k=length, d=d, smooth_k =k, append=True)
        df.dropna(inplace=True)
        return df

    
    @staticmethod
    def bollinger(df,length =30, std=2 ):
        import pandas_ta  # noqa: F401  (registers df.ta)
        df.ta.bbands(close='Close', length=length, std=std, append=True)
        df.dropna(inplace=True)
        return df

    @staticmethod
    def stochastic_kd(df, length=7, smooth_k=10, d=3):
        """
        Slow stochastic in plain pandas (same maths as TradingView "Stoch" and
        pandas_ta.stoch): raw %K over `length` candles, smoothed by an SMA of
        `smooth_k`, then %D = SMA(`d`) of %K. Adds STOCH_K / STOCH_D columns.
        Warm-up rows are NaN; nothing is dropped.
        """
        df = df.copy()
        lowest = df['Low'].rolling(length).min()
        highest = df['High'].rolling(length).max()
        raw_k = 100 * (df['Close'] - lowest) / (highest - lowest)
        df['STOCH_K'] = raw_k.rolling(smooth_k).mean()
        df['STOCH_D'] = df['STOCH_K'].rolling(d).mean()
        return df

    @staticmethod
    def bollinger_ema(df, bb_length=30, bb_std=2, ema_length=20):
        """
        Adds BB_UPPER / BB_MID / BB_LOWER (SMA basis, population std — same as
        TradingView/Oanda charts) and EMA (exponential) columns. Does NOT drop
        rows: warm-up rows simply contain NaN, so candle indexes stay intact.
        """
        df = df.copy()
        close = df['Close']
        mid = close.rolling(bb_length).mean()
        dev = close.rolling(bb_length).std(ddof=0)
        df['BB_MID'] = mid
        df['BB_UPPER'] = mid + bb_std * dev
        df['BB_LOWER'] = mid - bb_std * dev
        df['EMA'] = close.ewm(span=ema_length, adjust=False).mean()
        return df
