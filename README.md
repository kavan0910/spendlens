# SpendLens

Drop in a bank statement (CSV, Excel or text-based PDF) and see where your money goes: income, spending, savings rate, subscriptions, trends, plus an optional AI analyst.

## Run

```bash
npm install
npm run dev        # http://localhost:5173  (add ?demo to auto-load sample data)
npm test           # accounting, parsing, bank-sync and AI-action tests
npm run start      # production build + server (app and bank API on http://localhost:4173)
```

## How the numbers work

- **Income**: money in from salary / other income.
- **Spending**: money out, net of refunds (a refund reduces spending; it is not income).
- **Investments**: counted as saved, not spent.
- **Transfers** (own-account moves, card bill payments): excluded so nothing is double counted.
- **Averages** use the real calendar span, so partial months don't skew them.
- Every import is checked against the statement's running balance column when one exists (shown as "N/N rows reconcile").

## Connect banks and cards (optional, near real-time)

SpendLens can sync transactions automatically from several banks and cards at once using [Plaid](https://plaid.com).
You sign in on the bank's own page; SpendLens never sees your password.

1. Create a free account at <https://dashboard.plaid.com>, copy your `client_id` and **Sandbox** secret.
2. Put them in `.env.local` (see `.env.example`): `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV=sandbox`.
3. Restart `npm run dev`, open **Accounts** and tap **Connect a bank or card**. Link as many as you like.
4. For real accounts, request Production access in the Plaid dashboard and set `PLAID_ENV=production`.
   Check Plaid's coverage list for your institution first (e.g. American Express in your country).

How it works: a small server (`server/`, mounted by Vite in dev) holds the Plaid secret and access tokens, which are
**encrypted at rest** in `server/data` (AES-256-GCM) and never sent to the browser. The app syncs on load, on window focus,
every 5 minutes, and on demand. Pending transactions are shown and replaced when they post, card payments and moves between your
own accounts are excluded so nothing is counted twice, money someone owed you can be marked **Paid me back** (it lowers your spending
instead of counting as income), and you can filter the whole dashboard by account.

"Real time" is limited by Plaid: banks typically publish new transactions within hours. Instant updates need Plaid webhooks,
which require a publicly reachable server (not implemented). No keys yet? **Accounts** has a clearly labelled *simulated*
demo bank and card to try the flow.

Limits: if you upload a statement file *and* connect the
same account, those transactions will appear twice, so use one or the other per account.

## Splitwise (optional)

Shared expenses are counted at **your share**, not at what left your account. A $100 dinner you paid for and split 50/50 shows up as $50.

**Free plan: import the CSV export.** On splitwise.com open a group and choose **Export as spreadsheet**. Do it for each group (and for Non-group expenses if you use them). In **Accounts → Splitwise**, select all the files at once and pick which person is you. Importing again replaces the previous import, and the data stays in your browser.

**Splitwise Pro: API key.** Splitwise only lets Pro members register an app. If you have Pro, open <https://secure.splitwise.com/apps>, register an app and paste its API key under *Have Splitwise Pro?* in the same place. It syncs automatically with your banks, only fetching what changed. The key is stored encrypted in `server/data` and never sent back to the browser. If both are set, the API connection wins.

How the numbers work:

- **You paid, others owe you**: the bank charge (found by amount within 5 days, small tips tolerated) is marked "split" and left out of totals. A Splitwise row for just your share replaces it.
- **Someone else paid**: your share is added as spending, in the category Splitwise used (mapped to SpendLens categories; you can still recategorise it).
- **Settle-ups** are transfers on both sides, so they are neither spending nor income. The bank row for a settle-up must match the amount exactly.
- **Paid but no matching bank charge** (cash, another app): counted at your share. If you did pay with a connected card but the amount differs a lot (currency conversion, tip added later), that charge is counted in full too; the Accounts drawer tells you how many expenses had no match.
- Everything is recomputed whenever the data changes, so removing the import, an edit or a deletion puts the numbers back.

Limits: the CSV shows only each person's net balance, so SpendLens assumes that when you are owed money you paid the whole bill (true for almost every expense) and an expense with a zero balance for you is treated as not yours. Several payers on one expense can make your share slightly off. There is no currency conversion (a Splitwise expense in another currency than the bank charge is not matched), and per friend balances are not shown.

## Split a trip with friends

For when you paid for everyone. Open **Split**, name the trip, add your friends, then add what you paid for: typed in (card or cash, in any listed currency) or picked from your transactions, several at once if they are shared the same way. Divide each one equally or by exact amounts. Each friend's card shows what they still owe you in your home currency (CAD by default), what it is made of, and a summary you can copy into a message. The **Split** button on a transaction starts from that purchase.

- **Your spending is your share.** A split transaction counts at your part only. Cash and typed-in expenses add your part to your spending; turn that off if the cash withdrawal already counts.
- **Rates.** Each foreign expense keeps its own, so a debt does not move when the exchange rate does. In order: what your card really charged, a rate you typed, the trip's cash rate (cash only), then the European Central Bank reference rate for that day. Without a rate it says so; it is never counted 1:1.
- **Cash.** Enter it by hand. You can set one rate for all the cash in a currency on a trip. Paid partly by card and partly in cash? Choose **Card and cash**; each part keeps its own rate.
- **Not in your bank yet?** Card purchases only arrive once the bank posts them. Type the expense in now, then edit it and match it to the bank transaction when it shows up, so it is counted once.
- **Only for the record.** Mark an expense **Only for me** (counts as your own spending) or **A friend paid** (counts nowhere). Neither changes what anyone owes or appears on a request. If part of what a friend paid was for you, tick **Take my part off what they owe me**: it lowers their balance, counts as your spending and is listed on their request.
- **Repayments** can be full or partial, in any currency. Link the deposit you received and it is not counted as income. An Interac e-Transfer whose sender and amount both match a friend's balance is recorded and linked by itself when it reaches your bank feed; if only one of them matches, Split asks you first. Delete the repayment to undo it.
- **Groups.** Save the people you often share with under **My groups**, and start a trip from one. Changing or deleting a group never changes a trip.
- **Bills, item by item.** Choose **By item** (or **Scan a bill**) and say who had what; an item with several people is shared equally. Tax is spread over the taxed items by price, tip and discounts over every item, so each person's total before and after tax adds up to the bill. The scan also reads how the bill was paid, so a bill paid with cash and card is filled in as both. Scanning sends the photo to Google Gemini and needs the same key as the AI chat; typing the items works without it. A linked transaction's bill has to match what you paid, and a foreign bill on a home currency charge uses what your card took.
- **Asking to pay.** Set your name and Interac e-Transfer email under **How friends pay you**, then use **Ask to pay** on a friend: you see the exact email, can add a note and choose which receipts go with it. Or open the text version in Messages (you press send there; no receipts) or copy it. Sending from SpendLens needs `SMTP_HOST`, `SMTP_USER` and `SMTP_PASS` in `.env.local`; without them it opens your mail app.
- **Limits:** only what you paid creates a debt. To settle expenses friends paid for you, use Splitwise.

## Investments tab

Connect a brokerage (e.g. Wealthsimple) the same way as a bank. Open the **Investments** tab to see holdings, allocation,
returns (money-weighted, only when your broker's deposit history is complete enough to be trustworthy), your investing pattern,
an explainable risk score, recent news with a simple word-list sentiment score, and an on-demand AI read.

- **Permission:** Plaid needs separate consent to read investment holdings. If the tab shows balances only, tap **Grant access**
  (you sign in to the brokerage once more). Plaid bills Investments as its own product once used, so check your plan.
- **Returns:** a brokerage often shares only a few recent transactions, so lifetime deposits are unknown and SpendLens shows no return
  rather than a made-up one. Fix it by typing each account's **Net deposits** (from your broker's app) into the "Get your real return"
  card, or let the daily sync build a "since tracking began" return (deposits are separated from growth).
- **History:** value history starts the day you connect and builds daily (the daily job records it).
- **Live prices (optional):** set `FINNHUB_KEY` (free at finnhub.io) to revalue US-listed holdings every minute with real-time quotes,
  converted into your account currency. Quotes are rejected if they are far from the broker's price, and every price is labelled
  (live / close / broker). Canadian (TSX) listings and some thin ETFs stay on the broker's price. Without a key you see the broker's own prices.
- **Price history (optional):** set `ALPHAVANTAGE_KEY` for volatility, beta and worst-drop. Without it those are not shown.
- **Exchange rates:** foreign-currency holdings are left out of totals until you accept the day's ECB reference rate (one click) or enter your own.
- Not investment advice. Headline sentiment is a crude signal, not a forecast.

## Markets tab

A watchlist with live prices, MA Emperor candlestick charts, buy/sell signals with email alerts, analyst forecasts and top analyst picks.

- **Watchlist**: add any Yahoo ticker (`AAPL`, `SHOP.TO`, `BTC-USD`). Stored in `server/data/markets.json`.
- **Charts**: TradingView's lightweight-charts with the MA Emperor ribbon and 6 EMA overlay. **P** is EMA 13 crossing above EMA 21 (buy), **N** the reverse. Intraday, daily and weekly presets; ribbon type and lengths are adjustable per chart.
- **Signals**: `npm run start` runs a background scanner (every 15 min, wall-clock based so it catches up after the Mac sleeps). Each fresh crossover is emailed once per symbol, bar and timeframe, and the last scan is kept so the tab opens instantly.
- **Forecast**: TradingView analyst price targets, rating gauge, revenue and EPS estimates for any ticker. **Top picks** is TipRanks' top analyst list, refreshed daily.

Email needs `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` (a Gmail App Password) and `ALERT_EMAIL_TO` in `.env.local` (see `.env.example`). Daily signals are on by default; set `SCAN_TIMEFRAME_IDS=1d,1h` and remove `DISABLE_1H_SIGNAL_EMAILS` to add hourly ones (opt-in per symbol from Charts). The scanner starts only with `npm run start` or the background service, never with `npm run dev`, so a dev server never sends duplicate alerts. Deep links: `#markets/charts/AAPL`, `#markets/forecast/NVDA`, `#markets/signals`.

## Trading agent

A self-improving trading research engine (Python, in `trading/`) behind the **Trading** tab. Enter a ticker and press **Research**:

1. Ten years of daily prices are fetched from Yahoo and **frozen** per symbol (`server/data/trading/<SYM>.csv`), split into research (older 70%) and holdout (newest 30%).
2. Gemini agents read the evaluation of the current strategy (weak regimes, drawdown, parameter sensitivity) on the research window only and propose bounded parameter changes. A deterministic review checks each one for look-ahead bias.
3. Changes that improve on their parent are validated by fixed tests the AI does not control: out-of-sample holdout, walk-forward, parameter stability, doubled trading costs, and beating the current champion. Passing strategies become the champion; **Paper trade champion** replays it over the holdout.

Setup (once): `python3 -m venv trading/.venv && trading/.venv/bin/pip install -r trading/requirements.txt`. The server passes `VITE_GEMINI_API_KEY` (or `GEMINI_API_KEY`) to the engine through its environment, never through the page. Optional: `TRADING_LLM=none` for heuristic agents only, `TENGINE_GEMINI_MODEL` (default `gemini-flash-lite-latest`), `TRADING_PYTHON` for another interpreter.

It works remotely through the same Tailscale setup as the rest of SpendLens. One research job runs at a time. **Refresh data** archives a symbol's registry and starts over, since a new dataset means a new holdout. The holdout allows 25 validations per dataset, because each extra look leaks a little information. Nothing places real orders, and backtests are not predictions. Engine tests: `cd trading && .venv/bin/python -m pytest -q`.

## Couch Investor tab

Ask what the YouTube investor **Couch Investor** (Neil) would do with a stock. Type a ticker (and optionally a question) and press **Ask Neil**:
the agent checks his own past calls and trades on it, pulls live prices and fundamentals, reads the latest news, and answers with a verdict
(BUY, ADD, HOLD, TRIM, SELL, AVOID or WATCH), its conviction, a buy zone, what would change his mind and his full reasoning. Leave
**Use my holding** on and it is told how many shares you own (from your connected brokerage), your average cost and the position's weight.

- **The agent** is a separate project, `~/Documents/Code/couch-investor-agent`, built from all 2,356 videos on his channel (2020-2026).
  SpendLens runs it with the local Claude Code CLI (`claude -p --agent couch-investor`), so it uses the Claude subscription signed in on
  this Mac. No API key is stored in SpendLens, and each run counts toward that subscription's usage limits.
- **Setup:** none if the agent is in the default folder and Claude Code is installed and signed in. Otherwise set `COUCH_AGENT_DIR` and/or
  `COUCH_CLAUDE_BIN` in `.env.local`. Optional: `COUCH_MODEL` (e.g. `sonnet` for cheaper runs), `COUCH_TIMEOUT_MS` (default 10 minutes).
- A run takes about 30 seconds to 3 minutes. One runs at a time; every answer is saved in `server/data/couch/runs` and listed under
  **Past answers**. Deep link: `#couch/NBIS`. Server code: `server/couch.ts` (`/api/couch`), UI: `src/Couch.tsx`, tests: `server/__tests__/couch.test.ts`.
- It imitates one person's public commentary with an AI model. It can be wrong, it is not investment advice, and nothing places orders.

## Use it from anywhere (free, private, no hosting)

The safest way is **Tailscale**: your Mac and your phone or laptop join a private encrypted network, and only your signed in
devices can open SpendLens. Nothing is exposed to the public internet, there are no open ports, and no account on a hosting
service. (Public tunnels such as ngrok or Cloudflare would put a login free page about your finances on the internet.)

1. **Install Tailscale** on this Mac and on your phone or other computer (<https://tailscale.com/download>, free for personal use).
   Sign in with the same account on every device and turn on two step verification on that account.
2. **Run SpendLens in the background** so it is there whenever the Mac is on:
   `npm run service:install` (add `-- --keep-awake` to stop the Mac idling to sleep). It starts at login and restarts if it stops.
   Remove it any time with `npm run service:uninstall`.
3. **Share it privately:** `tailscale serve --bg 4173`
4. Open the address `npm run remote:status` prints (like `https://your-mac.your-tailnet.ts.net`) on any signed in device.

How it stays safe: the server listens on this Mac only and refuses any request that did not come through Tailscale Serve
(which authenticates the person). Do not use `tailscale funnel`, which makes it public; SpendLens would refuse those requests anyway.
To allow only your own login, set `TAILSCALE_ALLOWED_USERS=you@example.com` in `.env.local`.

Your rules, custom categories, exchange rates, net deposits, split trips and hand picked categories are kept on the server and follow you across
devices. Chat history and the light or dark choice stay per device. The Mac has to be on and awake for remote access to work.

Anyone who can open the page can read the Gemini key placed in `VITE_GEMINI_API_KEY` (it is built into the page), which is fine on a private network only.

## Daily sync

`npm run sync:install` schedules a daily sync (macOS). `npm run sync` runs it now; `npm run sync:status` shows recent runs.

**Amex by itself (optional).** Amex asks for a new one-time code about once a day. With `AMEX_AUTO_SIGNIN=true`, the daily job opens Plaid's
reconnect window in its own Chrome profile, picks "Email me", reads the code and enters it. No bank password is stored: Plaid already holds the login.

1. `npm i -g chrome-devtools-axi`, and optionally pin its driver: `npm i --prefix ~/.spendlens-browser/mcp chrome-devtools-mcp@<version>`.
2. In Gmail, add a filter that forwards only Amex's code emails to the mailbox in `SMTP_USER`.
3. Test it once with `node server/job.ts --signin`.

Tapping **Reconnect** on Amex in the app, from any device, runs the same sign-in on the Mac (three times a day at most).
The daily job tries once a day at most. Both stop at any screen they do not know. If the daily job fails, you get the usual "sign in again" email with the reason.

## AI chat (optional)

Uses the Gemini API directly from the browser. Put a key in `.env.local` as `VITE_GEMINI_API_KEY=...` or paste it in the chat panel. **Don't deploy a build that contains your key**: `VITE_` variables are bundled into the client. For a public deployment, proxy the call through a server.

## Privacy

Uploaded statements are parsed in the browser and stored in localStorage. If you connect accounts, the transactions are also cached
in an encrypted file on the machine running the server. Transactions leave your machine only when you use the AI chat (sent to Google)
or when Plaid fetches them from your bank. A bill photo goes to Google Gemini when you scan it, and a payment request you email from Split
goes through the mail server you configured.
