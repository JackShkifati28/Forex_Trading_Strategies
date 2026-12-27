# Forex app design

A clickable design for a mobile app built around the strategies in this repo. It shows signals as cards, explains what triggered each one, and tests strategies on past prices.

**This is a design, not a working app.** Every price, trade and result in it is made up and says nothing about how the real strategies perform. Nothing in this folder is used by the bot.

| Live signals | Why it triggered | Backtest results | Saved views |
| --- | --- | --- | --- |
| ![Live signals](walkthrough/live.webp) | ![Why a signal triggered](walkthrough/why.webp) | ![Backtest results](walkthrough/btresult.webp) | ![Saved views](walkthrough/views.webp) |

## What is here

- [`walkthrough.pdf`](walkthrough.pdf): the app explained screen by screen. GitHub can show it directly.
- [`walkthrough/index.html`](walkthrough/index.html): the same walkthrough as a web page, with the clickable design built in. Download or clone the repo, then open this file in a browser.
- [`walkthrough/app.html`](walkthrough/app.html): only the clickable design, at phone size.
- [`REQUIREMENTS.md`](REQUIREMENTS.md): what the app needs to do.
- [`design/`](design): source files from the Claude design canvas. `Main.dc.html` holds the whole app and the other files show it at one screen. These need the canvas to display. To view the design, use `walkthrough/app.html`.
