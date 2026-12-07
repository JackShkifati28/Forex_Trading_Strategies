from datetime import datetime, timedelta

import pandas as pd
import pytest

from Core.retrace_ledger import RetraceLedger
from Core.indicator import Indicator
from strategies.bb_ema_retrace import BBEmaRetrace, evaluate, monthly_direction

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


def test_ledger_shows_monthly_stochastic(tmp_path):
    ledger = RetraceLedger(db_path=str(tmp_path / "r.db"), title="Daily Retrace")
    ledger.update_status("EUR_USD", "BUY", "t1", "t2", 1.1, monthly_trend="BUY")
    ledger.update_status("USD_CAD", "SELL", "t1", "t2", 1.3, monthly_trend="SELL")
    msg, _ = ledger.get_ledger_with_history()
    assert "Monthly Direction: STOCH UP 📈" in msg
    assert "Monthly Direction: STOCH DOWN 📉" in msg


def test_old_db_gets_monthly_columns(tmp_path):
    import sqlite3
    db = str(tmp_path / "old.db")
    conn = sqlite3.connect(db)
    conn.execute("""CREATE TABLE alerts (pair TEXT PRIMARY KEY, signal TEXT, touch_time TEXT,
                    signal_time TEXT, price REAL, sent INTEGER DEFAULT 0)""")
    conn.execute("INSERT INTO alerts VALUES ('EUR_USD','SELL','t1','t2',1.1,1)")
    conn.commit()
    conn.close()

    ledger = RetraceLedger(db_path=db, title="Daily Retrace")
    msg, _ = ledger.get_ledger_with_history()  # old row without values still renders
    assert "EUR_USD" in msg and "Monthly Direction" not in msg
    ledger.update_status("EUR_USD", "SELL", "t1", "t2", 1.1, monthly_trend="SELL")
    assert not ledger.has_updates()  # refreshed values alone don't re-alert
    msg, _ = ledger.get_ledger_with_history()
    assert "STOCH DOWN 📉" in msg


def test_removal_right_after_restart_is_broadcast(tmp_path):
    db = str(tmp_path / "r.db")
    ledger = RetraceLedger(db_path=db, title="Daily Retrace")
    ledger.update_status("EUR_USD", "SELL", "t1", "t2", 1.1)
    _, sent = ledger.get_ledger_with_history()
    ledger.mark_pairs_as_sent(sent)

    # Restart: fresh ledger object on the same DB, then the signal is removed
    restarted = RetraceLedger(db_path=db, title="Daily Retrace")
    restarted.deactivate_signal("EUR_USD")
    assert restarted.has_updates()
    msg, _ = restarted.get_ledger_with_history()
    assert "❌ *EUR_USD*" in msg


# ---------------------------------------------------------------------------
# Strategy <-> ledger wiring
# ---------------------------------------------------------------------------

def make_monthly(closes, complete_last=False):
    """Monthly candles from a list of closes (range +-1 around each close)."""
    rows = []
    for i, c in enumerate(closes):
        rows.append({
            "Date": f"{2020 + i // 12}-{i % 12 + 1:02d}-01T00:00:00.000000000Z",
            "Open": c, "High": c + 1, "Low": c - 1, "Close": c,
            "Volume": 100, "Complete": True,
        })
    if rows:
        rows[-1]["Complete"] = complete_last
    return pd.DataFrame(rows)


MONTHLY_UP = make_monthly([100 + i for i in range(40)] + [999])     # last (open) candle ignored
MONTHLY_DOWN = make_monthly([200 - i for i in range(40)] + [0])
MONTHLY_TURNS_DOWN = make_monthly([100 + i for i in range(36)] + [120, 110, 100, 90])
MONTHLY_TURNS_UP = make_monthly(
    [100 + i for i in range(26)] + [110 - 5 * i for i in range(8)] + [75 + 8 * i for i in range(6)] + [0]
)


def wire(api, tf_candles, monthly):
    """Route get_candles by granularity: 'M' -> monthly, anything else -> tf_candles."""
    holder = {"tf": tf_candles, "M": monthly}
    api.get_candles.side_effect = lambda pair, tf, count: holder["M" if tf == "M" else "tf"]
    return holder


def test_stochastic_matches_hand_calculation():
    df = pd.DataFrame({
        "High":  [10, 12, 11, 13, 14],
        "Low":   [8, 9, 9, 10, 11],
        "Close": [9, 11, 10, 12, 13],
    })
    out = Indicator.stochastic_kd(df, length=3, smooth_k=2, d=2)
    # raw %K: idx2 = (10-8)/(12-8)=50, idx3 = (12-9)/(13-9)=75, idx4 = (13-9)/(14-9)=80
    assert out["STOCH_K"].iloc[3] == pytest.approx(62.5)
    assert out["STOCH_K"].iloc[4] == pytest.approx(77.5)
    assert out["STOCH_D"].iloc[4] == pytest.approx(70.0)


def test_monthly_direction():
    assert monthly_direction(MONTHLY_UP) is None  # flat uptrend: %K == %D == 100-ish
    assert monthly_direction(MONTHLY_TURNS_DOWN) == "SELL"
    assert monthly_direction(MONTHLY_TURNS_UP) == "BUY"
    assert monthly_direction(make_monthly([100, 101, 102])) is None  # not enough history


def test_strategy_writes_and_removes_signals(tmp_path, mocker):
    ledger = RetraceLedger(db_path=str(tmp_path / "r.db"), title="Daily Retrace")
    api = mocker.MagicMock()
    bot = BBEmaRetrace("EUR_USD", api, mocker.MagicMock(), ledger, timeframe="D")
    h = wire(api, make_candles([TOUCH_UPPER, q(1.0005)]), MONTHLY_TURNS_DOWN)

    bot.run_cycle()
    stored = ledger.get_active_signal("EUR_USD")
    assert stored and stored["signal"] == "SELL"
    msg, _ = ledger.get_ledger_with_history()
    assert "Monthly Direction: STOCH DOWN 📉" in msg

    # Same last candle -> no re-evaluation
    api.get_candles.reset_mock()
    bot.run_cycle()
    assert api.get_candles.call_count == 1  # only the cheap probe

    h["tf"] = make_candles([TOUCH_UPPER, q(1.0005), DEEP_LOWER])
    bot.run_cycle()
    assert ledger.get_active_signal("EUR_USD") is None


def test_signal_held_back_when_monthly_disagrees(tmp_path, mocker):
    ledger = RetraceLedger(db_path=str(tmp_path / "r.db"), title="4H Retrace")
    api = mocker.MagicMock()
    bot = BBEmaRetrace("EUR_USD", api, mocker.MagicMock(), ledger, timeframe="H4")
    wire(api, make_candles([TOUCH_UPPER, q(1.0005)]), MONTHLY_TURNS_UP)  # EMA says SELL, monthly BUY

    bot.run_cycle()
    assert bot.state.active is not None and bot.state.active.signal == "SELL"
    assert ledger.get_active_signal("EUR_USD") is None
    assert not ledger.has_updates()


def test_signal_removed_when_monthly_turns_against_it(tmp_path, mocker):
    ledger = RetraceLedger(db_path=str(tmp_path / "r.db"), title="4H Retrace")
    api = mocker.MagicMock()
    bot = BBEmaRetrace("EUR_USD", api, mocker.MagicMock(), ledger, timeframe="H4")
    h = wire(api, make_candles([TOUCH_LOWER, q(1.0015)]), MONTHLY_TURNS_UP)  # BUY + monthly BUY

    bot.run_cycle()
    assert ledger.get_active_signal("EUR_USD")["signal"] == "BUY"

    # New candle closes, EMA BUY still valid, but monthly is now SELL -> removed
    h["tf"] = make_candles([TOUCH_LOWER, q(1.0015), q(1.0012)])
    h["M"] = MONTHLY_TURNS_DOWN
    bot.run_cycle()
    assert bot.state.active is not None and bot.state.active.signal == "BUY"
    assert ledger.get_active_signal("EUR_USD") is None


def test_monthly_fetch_failure_retries_next_cycle(tmp_path, mocker):
    ledger = RetraceLedger(db_path=str(tmp_path / "r.db"), title="4H Retrace")
    api = mocker.MagicMock()
    bot = BBEmaRetrace("EUR_USD", api, mocker.MagicMock(), ledger, timeframe="H4")
    h = wire(api, make_candles([TOUCH_UPPER, q(1.0005)]), None)

    bot.run_cycle()
    assert bot.last_processed_candle is None
    h["M"] = MONTHLY_TURNS_DOWN
    bot.run_cycle()
    assert ledger.get_active_signal("EUR_USD")["signal"] == "SELL"
