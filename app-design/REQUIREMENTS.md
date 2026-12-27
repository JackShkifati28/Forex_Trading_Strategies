# App requirements

As of December 27, 2026. The app has been designed but not built.

## Alerts, charts and indicators

- Custom alerts, created from chosen criteria or by picking a point on a chart.
- The same indicators OANDA offers, each with custom settings.
- Signals shown as interactive cards instead of a text ledger. Opening a card shows the chart, the indicators, which criteria triggered it, where the trigger occurred and how it was generated.

## Backtesting (historical data)

Test any custom strategy against past prices to see how it would have performed.

- Test one strategy or a combination of several.
- Select date ranges, assets and timeframes.
- Show entry and exit points on the chart.
- Report win rate, profitability, risk to reward, drawdown and signal frequency.
- Show exactly where and why each condition was satisfied or failed.
- Compare strategies and variations with each other.

Backtesting is only for historical evaluation. It never generates live alerts or acts as a monitor.

## Live strategy monitoring (live data)

- Evaluate conditions continuously as new prices arrive.
- Send an alert when a strategy's conditions are satisfied.
- Track active signals, past triggers and strategy performance.
- Monitor single or combined strategies.
- Explain each alert visually: what triggered it, which conditions were satisfied and where on the chart.

## Direct live creation

Backtesting is optional. A strategy can be defined, saved and activated on live data without running a backtest first.

## Shared strategy definitions

Both modes use the same strategy definition and condition logic. A user can:

- create a strategy and backtest it
- create a strategy and send it straight to live monitoring
- backtest, refine, then go live
- change a strategy or make a new version without losing earlier backtest results or performance records

In the design, editing a live strategy saves a new version. The live version keeps running until the user switches.

**Core principle.** Backtesting answers "How would this strategy have performed historically?" Live monitoring answers "What is this strategy detecting in the market right now?" They are independent workflows on the same strategy engine.

## Custom views

Several saved views, each with its own set of strategy windows.

## Also included

- **Monitoring health:** shows when prices were last checked and notifies the user if data stops.
- **Honest backtests:** include spread and slippage, and test on a period the strategy was not tuned on.
- **Live compared with backtest:** shows whether live results match what the backtest suggested.
- **Alert controls:** quiet hours, limits for each pair, and one grouped notification when several pairs signal together.
- **Trade journal:** mark signals as taken or skipped, add notes, and see which worked.
