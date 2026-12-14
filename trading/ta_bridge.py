"""SpendLens bridge to TradingAgents (https://github.com/TauricResearch/TradingAgents).

Reads one JSON request on stdin, runs the multi-agent analysis, prints plain-English
`PROGRESS <text>` lines while it works and one JSON result line at the end.
Research only: it returns a rating and reports. Nothing here places orders.

Request: {"ticker": "AAPL", "date": "YYYY-MM-DD", "analysts": [...], "depth": 1,
          "portfolio": {"cash": 1000, "currency": "CAD", "positions": [{"ticker", "quantity", "average_price"}]} | null,
          "dataDir": "/abs/path"}
Keys and model choices come from the environment (GOOGLE_API_KEY, TRADINGAGENTS_*), never argv.
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
import traceback

STEP = {
    "market_report": "The technical analyst read the price chart and indicators",
    "sentiment_report": "The sentiment analyst read news headlines, StockTwits and Reddit",
    "news_report": "The news analyst read company and world news",
    "fundamentals_report": "The fundamentals analyst read the company's financial statements",
    "investment_plan": "The bull and bear researchers debated, and the research manager made a call",
    "trader_investment_plan": "The trader turned the call into a concrete plan",
    "final_trade_decision": "The risk team argued it through and the portfolio manager decided",
}
TRANSIENT = re.compile(r"503|UNAVAILABLE|overloaded|high demand|429|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|timed? ?out|Connection(Error|Reset)", re.I)
# Free-tier quota that will not clear by waiting a minute: hand the run to the backup provider instead
QUOTA = re.compile(r"RESOURCE_EXHAUSTED|quota|per.?day|daily|429|rate.?limit", re.I)
GONKA_URL = "https://proxy.gonkabroker.com/v1"
ANALYST_LABEL = {"market": "technical", "social": "sentiment", "news": "news", "fundamentals": "fundamentals"}


def progress(text: str) -> None:
    print("PROGRESS " + text, flush=True)


def text_of(v) -> str:
    if v is None:
        return ""
    if isinstance(v, str):
        return v
    return json.dumps(v, default=str)


def plain_summary(llm, ticker: str, rating: str, decision: str, held: bool) -> dict:
    """A short summary a non-expert can read, written only from the portfolio manager's decision."""
    fallback = {"headline": f"The agents rate {ticker} {rating}.", "bullets": [], "next": "", "source": "rule"}
    prompt = (
        "Rewrite this trading decision for someone with no finance background. Use only facts in the text; "
        "do not add numbers that are not there. Return ONLY JSON: "
        '{"headline": str (one sentence, under 16 words), "bullets": [3 to 4 short plain sentences: why, the main risk, any price levels], '
        '"next": str (one sentence: what to do with a ' + ("position they already hold" if held else "stock they do not own") + ")}.\n\n"
        f"Ticker: {ticker}\nRating: {rating}\n\nDecision:\n{decision[:6000]}"
    )
    try:
        out = llm.invoke(prompt)
        content = out.content if isinstance(out.content, str) else "".join(
            p.get("text", "") if isinstance(p, dict) else str(p) for p in out.content)
        m = re.search(r"\{.*\}", content, re.S)
        j = json.loads(m.group(0), strict=False)  # models sometimes leave raw newlines inside strings
        return {"headline": str(j.get("headline", ""))[:200] or fallback["headline"],
                "bullets": [str(b)[:300] for b in (j.get("bullets") or [])][:4],
                "next": str(j.get("next", ""))[:300], "source": "llm"}
    except Exception:  # summary is a nicety; the decision itself is already in hand
        return fallback


def main() -> None:
    req = json.loads(sys.stdin.read() or "{}")
    ticker = str(req["ticker"]).upper()
    date = str(req["date"])
    data_dir = req["dataDir"]
    crypto = ticker.endswith("-USD")
    analysts = [a for a in (req.get("analysts") or ["market", "social", "news", "fundamentals"]) if a in ANALYST_LABEL]
    if crypto:
        analysts = [a for a in analysts if a != "fundamentals"] or ["market", "news"]
    depth = max(1, min(3, int(req.get("depth") or 1)))

    os.environ.setdefault("TRADINGAGENTS_NO_UPDATE_CHECK", "1")
    from tradingagents.agents.rating import run_rating
    from tradingagents.dataflows.config import run_config
    from tradingagents.default_config import build_default_config
    from tradingagents.graph.trading_graph import TradingAgentsGraph
    from tradingagents.portfolio import PortfolioContext

    cfg = build_default_config()
    if not os.environ.get("TRADINGAGENTS_LLM_PROVIDER"):
        cfg["llm_provider"] = "google"
        cfg["quick_think_llm"] = os.environ.get("TRADINGAGENTS_QUICK_THINK_LLM") or "gemini-3.5-flash-lite"
        cfg["deep_think_llm"] = os.environ.get("TRADINGAGENTS_DEEP_THINK_LLM") or "gemini-3.8-flash"
    cfg.update({
        "results_dir": os.path.join(data_dir, "logs"),
        "data_cache_dir": os.path.join(data_dir, "cache"),
        "memory_log_path": os.path.join(data_dir, "memory", "trading_memory.md"),
        "max_debate_rounds": depth,
        "max_risk_discuss_rounds": depth,
        "llm_max_retries": cfg.get("llm_max_retries") or 6,
        "checkpoint_enabled": True,
    })
    os.makedirs(os.path.dirname(cfg["memory_log_path"]), exist_ok=True)

    portfolio = PortfolioContext.model_validate(req["portfolio"]) if req.get("portfolio") else None
    held = bool(portfolio and portfolio.position_in(ticker))

    names = ", ".join(ANALYST_LABEL[a] for a in analysts)
    progress(f"Starting the agent team on {ticker} for {date} ({names} analysts, {cfg['quick_think_llm']} / {cfg['deep_think_llm']})")
    t0 = time.time()
    ta = TradingAgentsGraph(selected_analysts=analysts, config=cfg)
    backup_key = os.environ.get("GONKA_API_KEY")
    on_backup = False

    def switch_to_backup():
        """Rebuild the agent graph on the Gonka broker. The run's checkpoint is kept, so it carries on from the last finished step."""
        nonlocal ta, on_backup
        os.environ["OPENAI_COMPATIBLE_API_KEY"] = backup_key  # env only, never argv
        model = os.environ.get("GONKA_MODEL") or "deepseek-ai/DeepSeek-V4-Flash-0731"
        cfg.update({"llm_provider": "openai_compatible", "backend_url": os.environ.get("GONKA_BASE_URL") or GONKA_URL,
                    "quick_think_llm": model, "deep_think_llm": os.environ.get("GONKA_DEEP_MODEL") or model,
                    "quick_think_provider": None, "deep_think_provider": None,
                    "quick_think_backend_url": None, "deep_think_backend_url": None})
        ta = TradingAgentsGraph(selected_analysts=analysts, config=cfg)
        on_backup = True
        progress(f"The main AI model hit its free limit, so the backup (Gonka, {model}) takes over from the last finished step")
    if backup_key and os.environ.get("GONKA_FIRST"):  # for testing the backup without waiting for a quota error
        switch_to_backup()
    seen: set[str] = set()
    final: dict = {}
    asset = "crypto" if crypto else "stock"
    progress("Checking how the agents' past calls turned out, so this run can learn from them")
    # Each step is checkpointed, so when the AI provider is briefly overloaded the run waits and resumes
    # from the last finished step instead of starting over.
    for attempt in range(4):
        try:
            with run_config(ta.config), ta.checkpoint_scope(ticker, date, asset, portfolio) as tid:
                init = ta.create_run_state(ticker, date, asset, portfolio)
                args = ta.propagator.get_graph_args()
                if tid is not None:
                    args.setdefault("config", {}).setdefault("configurable", {})["thread_id"] = tid
                for _messages, state in ta.stream_run(ta.checkpoint_input(init), **args):
                    if not state:
                        continue
                    for key, label in STEP.items():
                        if key not in seen and state.get(key):
                            seen.add(key)
                            progress(label)
                    if "company_of_interest" in state:
                        final.update(state)
                ta.record_decision(ticker, date, final)
                ta.clear_checkpoint_on_success(ticker, date, asset, portfolio)
            break
        except Exception as e:  # noqa: BLE001
            text = f"{type(e).__name__} {e}"
            if backup_key and not on_backup and (QUOTA.search(text) or (attempt >= 1 and TRANSIENT.search(text))):
                switch_to_backup()
                continue
            if attempt == 3 or not TRANSIENT.search(text):
                raise
            wait = 45 * (attempt + 1)
            progress(f"The AI model is busy right now; waiting {wait} seconds, then carrying on from the last finished step")
            time.sleep(wait)
    rating = run_rating(final)
    decision = text_of(final.get("final_trade_decision"))
    progress("Writing a plain-English summary")
    summary = plain_summary(ta.quick_thinking_llm, ticker, rating, decision, held)

    debate = final.get("investment_debate_state") or {}
    risk = final.get("risk_debate_state") or {}
    print(json.dumps({
        "ticker": ticker, "date": date, "rating": rating, "summary": summary, "held": held,
        "seconds": round(time.time() - t0),
        "settings": ta.run_settings(),
        "reports": {
            "market": text_of(final.get("market_report")),
            "sentiment": text_of(final.get("sentiment_report")),
            "news": text_of(final.get("news_report")),
            "fundamentals": text_of(final.get("fundamentals_report")),
            "bull": text_of(debate.get("bull_history")),
            "bear": text_of(debate.get("bear_history")),
            "research_manager": text_of(final.get("investment_plan")),
            "trader": text_of(final.get("trader_investment_plan")),
            "risk": text_of(risk.get("history")),
            "decision": decision,
        },
    }, default=str), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # one readable error line for the server
        traceback.print_exc(file=sys.stderr)
        msg = f"{type(e).__name__}: {e}"
        print(json.dumps({"error": msg[:500]}), flush=True)
        sys.exit(1)
