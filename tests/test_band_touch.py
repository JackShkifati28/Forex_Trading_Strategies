from Core.retrace_ledger import RetraceLedger
from main import CHANNELS
from strategies.band_touch import BandTouch, evaluate_touch
from tests.test_bb_ema_retrace import (
    DEEP_LOWER, HIGH_UPPER, MONTHLY_TURNS_DOWN, MONTHLY_TURNS_UP,
    TOUCH_LOWER, TOUCH_UPPER, make_candles, q, wire,
)

BOTH_BANDS = (1.001, 1.050, 0.950)


def test_no_touch_no_signal():
    assert evaluate_touch(make_candles([])).active is None


def test_upper_touch_is_sell_without_ema_close():
    # Closes at 1.004, above the EMA: the EMA strategy would only arm here.
    a = evaluate_touch(make_candles([TOUCH_UPPER])).active
    assert a.signal == "SELL"
    assert a.touch_time == a.signal_time


def test_lower_touch_is_buy():
    assert evaluate_touch(make_candles([TOUCH_LOWER])).active.signal == "BUY"


def test_open_candle_is_ignored():
    assert evaluate_touch(make_candles([TOUCH_UPPER], complete_last=False)).active is None


def test_same_band_again_keeps_original_signal():
    first = evaluate_touch(make_candles([TOUCH_UPPER])).active
    again = evaluate_touch(make_candles([TOUCH_UPPER, q(1.001), HIGH_UPPER])).active
    assert again == first


def test_opposite_band_flips_signal():
    st = evaluate_touch(make_candles([TOUCH_UPPER, q(1.0005), DEEP_LOWER]))
    assert st.active.signal == "BUY"
    assert st.last_invalidated_at == st.active.signal_time


def test_candle_touching_both_bands_ends_signal():
    st = evaluate_touch(make_candles([TOUCH_UPPER, BOTH_BANDS]))
    assert st.active is None
    assert st.last_invalidated_at is not None


def make_bot(tmp_path, mocker, candles, monthly):
    ledger = RetraceLedger(str(tmp_path / "b.db"), "Forex-Band-touch 4H", show_ema_close=False)
    api = mocker.MagicMock()
    bot = BandTouch("EUR_USD", api, mocker.MagicMock(), ledger, timeframe="H4")
    return bot, ledger, wire(api, candles, monthly)


def test_ledger_message_has_band_touch_and_no_ema(tmp_path, mocker):
    bot, ledger, _ = make_bot(tmp_path, mocker, make_candles([TOUCH_UPPER]), MONTHLY_TURNS_DOWN)
    bot.run_cycle()
    msg, _ = ledger.get_ledger_with_history()
    assert "Forex-Band-touch 4H" in msg and "SELL" in msg
    assert "Band touch:" in msg and "Monthly Direction: STOCH DOWN" in msg
    assert "EMA" not in msg


def test_monthly_disagreement_holds_signal_back(tmp_path, mocker):
    bot, ledger, _ = make_bot(tmp_path, mocker, make_candles([TOUCH_UPPER]), MONTHLY_TURNS_UP)
    bot.run_cycle()
    assert ledger.get_active_signal("EUR_USD") is None


def test_signal_removed_when_monthly_flips(tmp_path, mocker):
    bot, ledger, h = make_bot(tmp_path, mocker, make_candles([TOUCH_LOWER]), MONTHLY_TURNS_UP)
    bot.run_cycle()
    assert ledger.get_active_signal("EUR_USD")["signal"] == "BUY"
    h["tf"], h["M"] = make_candles([TOUCH_LOWER, q(1.0)]), MONTHLY_TURNS_DOWN
    bot.run_cycle()
    assert ledger.get_active_signal("EUR_USD") is None


def test_signal_removed_on_opposite_touch(tmp_path, mocker):
    bot, ledger, h = make_bot(tmp_path, mocker, make_candles([TOUCH_UPPER]), MONTHLY_TURNS_DOWN)
    bot.run_cycle()
    assert ledger.get_active_signal("EUR_USD")["signal"] == "SELL"
    h["tf"] = make_candles([TOUCH_UPPER, q(1.0005), DEEP_LOWER])
    bot.run_cycle()
    assert ledger.get_active_signal("EUR_USD") is None  # BUY disagrees with monthly SELL


def test_channels():
    by_title = {c.title: c for c in CHANNELS}
    assert set(by_title) == {"Forex-Band-touch 4H", "4H Retrace"}
    touch, retrace = by_title["Forex-Band-touch 4H"], by_title["4H Retrace"]
    assert touch.timeframe == retrace.timeframe == "H4"
    assert (touch.chat_env, retrace.chat_env) == ("GROUP_ID_DAILY", "GROUP_ID_4H")
    assert retrace.db_path == "Logs/retrace_4h.db"
    assert touch.db_path not in ("Logs/retrace_daily.db", retrace.db_path)
