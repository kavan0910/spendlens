# Trading agents

SpendLens's Trading tab runs [TradingAgents](https://github.com/TauricResearch/TradingAgents) (Tauric Research, Apache-2.0):
analysts (technical, sentiment, news, fundamentals) write reports, a bull and a bear researcher debate, a trader drafts a
plan, a risk team argues it through and a portfolio manager gives a rating: Buy, Overweight, Hold, Underweight or Sell.

- `ta_bridge.py` takes one JSON request on stdin, prints `PROGRESS ...` lines and a final JSON result. The server
  (`server/trading.ts`) runs it in `trading/.venv` and stores results in `server/data/trading/agents/runs/<SYMBOL>.json`.
- The agents' memory log is `server/data/trading/agents/memory/trading_memory.md`: each run settles earlier calls against
  the realised return and writes a reflection that later runs read.
- Models: Gemini by default (`GEMINI_API_KEY` / `VITE_GEMINI_API_KEY` is passed as `GOOGLE_API_KEY`), quick tier
  `gemini-3.5-flash-lite`, deep tier `gemini-3.8-flash`. Any `TRADINGAGENTS_*` variable in `.env.local` overrides this, e.g.
  `TRADINGAGENTS_LLM_PROVIDER=anthropic` with `ANTHROPIC_API_KEY`.
- Research and paper trading only. Nothing places real orders.

Install: `python3 -m venv trading/.venv && trading/.venv/bin/pip install -r trading/requirements.txt`

The previous self-improving EMA engine is archived in `archive/tengine-2026-11-16.tar.gz`; its old data files in
`server/data/trading/*.db|*.csv` were left in place.

## Backup AI
If GONKA_API_KEY is set and the main model hits its free limit, the run switches to the Gonka broker (proxy.gonkabroker.com, DeepSeek V4 Flash) and carries on from the last finished step. GONKA_MODEL / GONKA_DEEP_MODEL change the model.
