import pandas_ta as ta

class Indicator:

    @staticmethod
    def stocastic(df, length = 14, d =3, k= 3):
        df.ta.stoch(high=df['High'], low=df['Low'], close=df['Close'], k=length, d=d, smooth_k =k, append=True)
        df.dropna(inplace=True)
        return df

    @staticmethod
    def bollinger(df,length =30, std=2 ):
        df.ta.bbands(close='Close', length=length, std=std, append=True)
        df.dropna(inplace=True)
        return df
    
    @staticmethod
    def Macd(df, fast =3, slow =10, length=16, mamode=None):
        # mamode=None keeps pandas_ta's default (EMA), so existing callers are
        # unchanged. Pass mamode="sma" for the true Linda Raschke 3-10.
        # Column names are identical either way (MACD_3_10_16 etc).
        df.ta.macd(fast=fast, slow=slow, signal=length, mamode=mamode, append=True)
        df.dropna(inplace=True)
        return df