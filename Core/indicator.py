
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
