from datetime import datetime, timedelta

import pandas as pd
import pytest

from Core.retrace_ledger import RetraceLedger
from strategies.bb_ema_retrace import BBEmaRetrace, evaluate

BASE = datetime(2026, 7, 15, 12, 0)


def make_candles(spec, complete_last=True):
    """
    spec: list of (close, high, low). Preceded by 60 quiet candles oscillating
    1.000 / 1.002 so the 30-period bands are tight and untouched.
    """
    rows = []
    quiet = [(1.000 if i % 2 == 0 else 1.002) for i in range(60)]
    all_specs = [(c, c + 0.0005, c - 0.0005) for c in quiet] + list(spec)
    for i, (c, h, l) in enumerate(all_specs):
        rows.append({
            "Date": (BASE + timedelta(hours=4 * i)).strftime("%Y-%m-%dT%H:%M:%S.000000000Z"),
            "Open": c, "High": h, "Low": l, "Close": c,
            "Volume": 100, "Complete": True,
        })
    if not complete_last:
        rows[-1]["Complete"] = False
    return pd.DataFrame(rows)


def q(c):
    """A quiet candle with a tight range around close c."""
    return (c, c + 0.0005, c - 0.0005)


TOUCH_UPPER = (1.004, 1.008, 1.003)
TOUCH_LOWER = (0.998, 0.999, 0.994)
DEEP_LOWER = (0.990, 0.991, 0.980)
HIGH_UPPER = (1.012, 1.020, 1.011)


# ---------------------------------------------------------------------------
# Pure signal logic
# ---------------------------------------------------------------------------

def test_no_signal_in_quiet_market():
    st = evaluate(make_candles([]))
    assert st.active is None
    assert st.armed is None


def test_touch_upper_alone_only_arms():
    st = evaluate(make_candles([TOUCH_UPPER]))
    assert st.active is None
    assert st.armed == "UPPER"


def test_sell_after_upper_touch_and_close_below_ema():
    st = evaluate(make_candles([TOUCH_UPPER, q(1.0005)]))
    assert st.active is not None
    assert st.active.signal == "SELL"
    assert st.active.price == pytest.approx(1.0005)
    assert st.active.touch_time != st.active.signal_time


def test_sell_invalidated_when_lower_band_touched():
    st = evaluate(make_candles([TOUCH_UPPER, q(1.0005), DEEP_LOWER]))
    assert st.active is None
    assert st.last_invalidated_at is not None
    # The lower touch arms a potential BUY
    assert st.armed == "LOWER"


def test_buy_after_lower_touch_and_close_above_ema():
    st = evaluate(make_candles([TOUCH_LOWER, q(1.0015)]))
    assert st.active is not None
    assert st.active.signal == "BUY"


def test_buy_invalidated_when_upper_band_touched():
    st = evaluate(make_candles([TOUCH_LOWER, q(1.0015), HIGH_UPPER]))
    assert st.active is None


def test_signal_waits_any_number_of_candles_for_ema_close():
    # Touch upper, then hover above the EMA for a while, then close below it.
    spec = [TOUCH_UPPER] + [q(1.003)] * 5 + [q(0.9995)]
    st = evaluate(make_candles(spec))
    assert st.active is not None and st.active.signal == "SELL"


def test_incomplete_candle_is_ignored():
    # The EMA-cross candle is still forming -> no signal yet.
    st = evaluate(make_candles([TOUCH_UPPER, q(1.0005)], complete_last=False))
    assert st.active is None
    assert st.armed == "UPPER"


def test_repeat_setup_keeps_original_signal():
    first = evaluate(make_candles([TOUCH_UPPER, q(1.0005)]))
    again = evaluate(make_candles([TOUCH_UPPER, q(1.0005), TOUCH_UPPER, q(1.0005)]))
    assert again.active.signal == "SELL"
    assert again.active.signal_time == first.active.signal_time


# ---------------------------------------------------------------------------
# Ledger
# ---------------------------------------------------------------------------

def test_ledger_resend_only_on_new_signal(tmp_path):
    ledger = RetraceLedger(db_path=str(tmp_path / "r.db"), title="4H Retrace")
    ledger.update_status("EUR_USD", "SELL", "t1", "t2", 1.1)
    assert ledger.has_updates()
    msg, sent = ledger.get_ledger_with_history()
    assert "4H Retrace" in msg and "EUR_USD" in msg and "SELL" in msg
    ledger.mark_pairs_as_sent(sent)
    assert not ledger.has_updates()

    # Re-asserting the same signal (e.g. after restart) does not re-alert
    ledger.update_status("EUR_USD", "SELL", "t1", "t2", 1.1)
    assert not ledger.has_updates()

    # Deactivation shows up as removed
    ledger.deactivate_signal("EUR_USD", override_time="t3")
    assert ledger.has_updates()
    msg, _ = ledger.get_ledger_with_history()
    assert "❌ *EUR_USD*" in msg


# ---------------------------------------------------------------------------
# Strategy <-> ledger wiring
# ---------------------------------------------------------------------------

def test_strategy_writes_and_removes_signals(tmp_path, mocker):
    ledger = RetraceLedger(db_path=str(tmp_path / "r.db"), title="Daily Retrace")
    api = mocker.MagicMock()
    bot = BBEmaRetrace("EUR_USD", api, mocker.MagicMock(), ledger, timeframe="D")

    api.get_candles.return_value = make_candles([TOUCH_UPPER, q(1.0005)])
    bot.run_cycle()
    stored = ledger.get_active_signal("EUR_USD")
    assert stored and stored["signal"] == "SELL"

    # Same last candle -> no re-evaluation
    api.get_candles.reset_mock()
    bot.run_cycle()
    assert api.get_candles.call_count == 1  # only the cheap probe

    api.get_candles.return_value = make_candles([TOUCH_UPPER, q(1.0005), DEEP_LOWER])
    bot.run_cycle()
    assert ledger.get_active_signal("EUR_USD") is None
