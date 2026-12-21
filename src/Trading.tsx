import { useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { CheckCircle, CircleNotch, ClockCounterClockwise, Lightbulb, Robot, UsersThree, WarningCircle } from '@phosphor-icons/react'
import PaperPortfolio from './PaperPortfolio'
import { ANALYSTS, RATING, trading, type Analysis, type Health, type Job, type Latest, type Rating, type RunSummary, type Underlying } from './lib/trading/api'
import { fig, maskText } from './lib/privacy'

/**
 * Trading agents (TradingAgents by Tauric Research): a team of AI analysts studies one stock, a bull and a bear
 * argue it out, a trader drafts a plan, a risk team pushes back, and a portfolio manager gives a five-step rating.
 * Research and paper trading only. Deep link: #trading/AAPL
 */

const fromHash = () => decodeURIComponent(location.hash.split('/')[1] ?? '').toUpperCase()
const DEPTH = [{ v: 1, label: 'Quick', hint: 'one round of debate' }, { v: 2, label: 'Thorough', hint: 'two rounds' }, { v: 3, label: 'Deep', hint: 'three rounds, slowest' }]
const REPORTS: { key: string; title: string; who: string }[] = [
  { key: 'decision', title: 'Final decision', who: 'Portfolio manager' },
  { key: 'trader', title: 'Trade plan', who: 'Trader' },
  { key: 'research_manager', title: 'Research call', who: 'Research manager, after the bull and bear debate' },
  { key: 'bull', title: 'The case for', who: 'Bull researcher' },
  { key: 'bear', title: 'The case against', who: 'Bear researcher' },
  { key: 'risk', title: 'Risk debate', who: 'Aggressive, neutral and conservative risk analysts' },
  { key: 'market', title: 'Price chart and indicators', who: 'Technical analyst' },
  { key: 'sentiment', title: 'Mood online', who: 'Sentiment analyst' },
  { key: 'news', title: 'News', who: 'News analyst' },
  { key: 'fundamentals', title: 'Financials', who: 'Fundamentals analyst' },
]
const fmtDate = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const fmtWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const fmtDur = (s: number) => s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`
const DEPTH_LABEL: Record<number, string> = { 1: 'Quick', 2: 'Thorough', 3: 'Deep' }
const ANALYST_LABEL: Record<string, string> = Object.fromEntries(ANALYSTS.map(a => [a.id, a.label]))

export default function Trading({ base = 'CAD' }: { base?: string }) {
  const [health, setHealth] = useState<Health | null>(null)
  const [latest, setLatest] = useState<Record<string, Latest>>({})
  const [symbol, setSymbol] = useState(fromHash)
  const [input, setInput] = useState(fromHash)
  const [runs, setRuns] = useState<RunSummary[]>([])          // every run for the open symbol
  const [shown, setShown] = useState<Analysis | null>(null)   // the run being read, in full
  const [allRuns, setAllRuns] = useState<RunSummary[]>([])    // every run, every symbol
  const [job, setJob] = useState<Job | null>(null)
  const [depth, setDepth] = useState(1)
  const [analysts, setAnalysts] = useState<string[]>(ANALYSTS.map(a => a.id))
  const [usePortfolio, setUsePortfolio] = useState(true)
  const [useUnderlying, setUseUnderlying] = useState(true)
  const [under, setUnder] = useState<Underlying | null>(null)
  const [err, setErr] = useState('')
  const [fatal, setFatal] = useState('')
  const poll = useRef(0)

  const loadHistory = useCallback(async (sym: string) => {
    if (!sym) return
    try { const r = await trading.analysis(sym); setRuns(r.runs); setShown(r.latest); setErr('') } catch (e) { setErr((e as Error).message) }
  }, [])
  const loadAll = useCallback(() => { trading.runs().then(r => setAllRuns(r.runs)).catch(() => {}) }, [])
  useEffect(() => { loadAll() }, [loadAll])
  /** Open any saved run in full. */
  const openRun = async (sym: string, id: string) => {
    try {
      const { run } = await trading.run(sym, id)
      if (sym !== symbol) { setSymbol(sym); setInput(sym); const r = await trading.analysis(sym); setRuns(r.runs) }
      setShown(run)
      setTimeout(() => document.getElementById('tr-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
    } catch (e) { setErr((e as Error).message) }
  }

  useEffect(() => {
    trading.health().then(h => {
      setHealth(h); setLatest(h.latest)
      if (h.job && !h.job.finishedAt) { setJob(h.job); if (!symbol) { setSymbol(h.job.symbol); setInput(h.job.symbol) } }
      const first = Object.entries(h.latest).sort((a, b) => b[1].finishedAt.localeCompare(a[1].finishedAt))[0]
      if (!symbol && first && !(h.job && !h.job.finishedAt)) { setSymbol(first[0]); setInput(first[0]) }
    }).catch(e => setFatal((e as Error).message))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (symbol) { if (shown && (shown.symbol ?? shown.ticker) !== symbol) setShown(null); window.history.replaceState(null, '', `#trading/${encodeURIComponent(symbol)}`); void loadHistory(symbol) } }, [symbol, loadHistory]) // eslint-disable-line react-hooks/exhaustive-deps

  // follow a running job until it finishes, then refresh
  useEffect(() => {
    if (!job || job.finishedAt) return
    poll.current = window.setInterval(async () => {
      try {
        const { job: j } = await trading.job()
        if (!j) return
        setJob(j)
        if (j.finishedAt) {
          clearInterval(poll.current)
          if (j.error) setErr(j.error)
          trading.latest().then(r => setLatest(r.latest)).catch(() => {})
          loadAll()
          if (j.symbol === symbol) void loadHistory(j.symbol)
        }
      } catch { /* transient */ }
    }, 2000)
    return () => clearInterval(poll.current)
  }, [job?.id, job?.finishedAt, symbol, loadHistory, loadAll]) // eslint-disable-line react-hooks/exhaustive-deps

  // leveraged/inverse fund? show what the agents will research instead
  useEffect(() => {
    const sym = input.trim().toUpperCase()
    if (!/^[A-Z0-9.\-^=]{1,16}$/.test(sym)) { setUnder(null); return }
    let dead = false
    const t = setTimeout(() => { trading.underlying(sym).then(r => { if (!dead) setUnder(r.underlying) }).catch(() => { if (!dead) setUnder(null) }) }, 350)
    return () => { dead = true; clearTimeout(t) }
  }, [input])

  const running = !!job && !job.finishedAt
  const ask = async (forced?: string) => {
    const sym = (forced ?? input).trim().toUpperCase()
    if (!sym) return
    setErr(''); setSymbol(sym); setInput(sym)
    try { setJob((await trading.analyze(sym, { analysts, depth, usePortfolio, useUnderlying })).job) } catch (e) { setErr((e as Error).message) }
  }
  const toggle = (id: string) => setAnalysts(a => a.includes(id) ? a.filter(x => x !== id) : [...a, id])

  if (fatal) return <div className="inv-empty"><h2>Trading is not available</h2><p>{fatal}. Run SpendLens with <code>npm run dev</code> or <code>npm run start</code> so the trading API is available.</p></div>
  if (health && !health.ready) return <div className="inv-empty"><h2>Install the trading agents</h2><p>Run <code>trading/.venv/bin/pip install -r trading/requirements.txt</code> in the SpendLens folder, then reload.</p></div>

  return (
    <div className="mk">
      <div className="inv-head"><div><div className="eyebrow">Trading agents</div><h1>Ask a team of AI analysts</h1></div></div>

      <PaperPortfolio base={base} busy={running} latest={latest} followRule={health?.followRule}
        onAsk={sym => { setInput(sym); void ask(sym); document.getElementById('tr-research')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}
        onOpen={sym => { setSymbol(sym); setInput(sym); document.getElementById('tr-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }} />

      <div className="card" id="tr-research">
        <div className="mk-head">
          <div><h3><UsersThree size={16} /> Ask the agents about a stock</h3>
            <p className="sub">Analysts read the chart, the news, the mood online and the financial statements. A bull and a bear argue, a trader drafts a plan, a risk team pushes back, and a portfolio manager gives one of five ratings: Buy, Overweight, Hold, Underweight or Sell. A full run takes about 10 to 25 minutes; fewer analysts is faster. Every call is checked later against what the price really did, and the next run reads those lessons.</p></div>
        </div>
        <form className="tr-form" onSubmit={e => { e.preventDefault(); void ask() }}>
          <input type="text" value={input} onChange={e => setInput(e.target.value)} placeholder="Ticker: AAPL, SHOP.TO, BTC-USD" aria-label="Ticker" autoCapitalize="characters" spellCheck={false} list="tr-symbols" />
          <datalist id="tr-symbols">{Object.keys(latest).map(s => <option key={s} value={s} />)}</datalist>
          <select value={depth} onChange={e => setDepth(Number(e.target.value))} aria-label="How long the agents debate">{DEPTH.map(d => <option key={d.v} value={d.v}>{d.label} · {d.hint}</option>)}</select>
          <button type="button" className={`tr-toggle${usePortfolio ? ' on' : ''}`} role="switch" aria-checked={usePortfolio} onClick={() => setUsePortfolio(v => !v)} title="Tell the agents your paper cash and how much of this stock you hold">
            <span className="switch-mini"><i /></span>Use my paper portfolio
          </button>
          <button className="btn primary" type="submit" disabled={running || !input.trim() || !analysts.length || !health?.keyReady}><Robot size={15} /> {running ? 'Agents working…' : 'Ask the agents'}</button>
        </form>
        {under && (
          <div className="tr-under">
            <p><b>{under.fund}</b> is a {under.leverage}x {under.direction === 'long' ? 'leveraged' : 'inverse'} fund on <b>{under.underlying}</b>{under.fundName ? <span className="muted"> ({under.fundName})</span> : null}. {useUnderlying
              ? <>The agents will research {under.underlying}{under.direction === 'short' ? ', and the rating is turned around for your fund because it bets against it' : ''}.</>
              : <>The agents will research the fund itself.</>}</p>
            <label className="tr-check"><input type="checkbox" checked={useUnderlying} onChange={e => setUseUnderlying(e.target.checked)} /> Research {under.underlying} instead of {under.fund}</label>
          </div>
        )}
        <div className="tr-chips" role="group" aria-label="Analysts">
          {ANALYSTS.map(a => (
            <button key={a.id} type="button" className={`tr-chip${analysts.includes(a.id) ? ' on' : ''}`} aria-pressed={analysts.includes(a.id)} onClick={() => toggle(a.id)} title={a.hint}>
              <CheckCircle size={14} weight={analysts.includes(a.id) ? 'fill' : 'regular'} /> {a.label}
            </button>
          ))}
          <span className="muted small">Fewer analysts finish faster.</span>
        </div>
        {health && !health.keyReady && <p className="act-err" role="alert">The agents need an AI key. Add GEMINI_API_KEY (or another provider's key) to .env.local and restart SpendLens.</p>}
        {err && <p className="act-err" role="alert">{err}</p>}
        {job && <JobPanel job={job} />}
      </div>

      {shown && <Result a={shown} runs={runs} onOpen={id => void openRun(shown.symbol ?? symbol, id)} />}
      {!shown && symbol && !running && <p className="muted">No analysis for {symbol} yet. Press Ask the agents to start.</p>}
      {allRuns.length > 0 && <History runs={allRuns} openId={shown?.id} onOpen={(s, id) => void openRun(s, id)} />}
      <p className="disclaimer">Research and paper trading only: nothing here places real orders. The agents are AI language models and can be wrong; their ratings are not investment advice. Agent framework: TradingAgents by Tauric Research. Prices from Yahoo Finance.</p>
    </div>
  )
}

/** Live progress in plain words while the agents work. */
function JobPanel({ job }: { job: Job }) {
  const done = !!job.finishedAt, failed = !!job.error
  const [now, setNow] = useState(Date.now())
  useEffect(() => { if (done) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [done])
  const secs = Math.max(0, Math.round(((done ? new Date(job.finishedAt!).getTime() : now) - new Date(job.startedAt).getTime()) / 1000))
  const steps = job.log.slice(-9)
  return (
    <div className={`tr-job${failed ? ' bad' : done ? ' done' : ''}`} aria-live="polite">
      <div className="tr-job-head">
        {failed ? <WarningCircle size={18} weight="fill" className="down" /> : done ? <CheckCircle size={18} weight="fill" className="up" /> : <CircleNotch size={18} className="spin" />}
        <b>{job.symbol}</b>
        <span className="muted small num">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}</span>
        <span className={`tag ${failed ? 'bad' : done ? 'ok' : 'warn'}`}>{failed ? 'Stopped' : done ? 'Done' : 'Working'}</span>
      </div>
      <ol className="tr-steps">{steps.map((l, i) => <li key={i} className={!done && i === steps.length - 1 ? 'now' : ''}>{l}</li>)}</ol>
      {failed && <p className="act-err">{job.error}</p>}
      {done && job.result && <p className="small"><b>Rated <span className={`tag ${RATING[job.result.rating].cls}`}>{job.result.rating}</span></b> · details below</p>}
    </div>
  )
}

/** One run in full: the call in plain words, what each agent said, how the run was set up, and its steps. */
const FLIP: Record<Rating, Rating> = { Buy: 'Sell', Overweight: 'Underweight', Hold: 'Hold', Underweight: 'Overweight', Sell: 'Buy', REVIEW: 'REVIEW' }
function Result({ a, runs, onOpen }: { a: Analysis; runs: RunSummary[]; onOpen: (id: string) => void }) {
  const failed = a.status === 'failed'
  const r = RATING[a.rating]
  const v = a.via
  const forFund = v ? (v.direction === 'short' ? FLIP[a.rating] : a.rating) : null
  const isLatest = !!runs.find(x => x.status === 'done') && runs.find(x => x.status === 'done')!.id === a.id
  const req = a.request
  return (
    <div className="card" id="tr-result">
      <div className="mk-head">
        <div><h3>{a.ticker}{v && <span className="muted"> for your {v.fund}</span>} · {fmtDate(a.date)}{!isLatest && !failed && <span className="tag mini" style={{ marginLeft: 8 }}>Earlier run</span>}</h3>
          <p className="sub">{fmtWhen(a.finishedAt)} · {a.held ? 'with your paper position in mind' : 'for someone who does not own it yet'} · took {fmtDur(a.seconds)}</p></div>
        {failed ? <div className="tr-rating"><span className="tag bad">Stopped</span></div>
          : <div className="tr-rating"><span className={`tag ${r.cls}`}>{a.rating}</span><span className="muted small">{r.plain}{v ? ` · ${a.ticker}` : ''}</span>
              {v && forFund && <span className="small">For {v.fund}: <span className={`tag mini ${RATING[forFund].cls}`}>{forFund}</span></span>}</div>}
      </div>
      {failed ? <p className="act-err">{a.error}</p> : <>
        {v && <p className="tr-lev small">{v.fund} moves about {v.leverage}x {v.direction === 'long' ? 'as much as' : 'the opposite of'} {a.ticker} each day. Over weeks it can lose value when {a.ticker} swings up and down, even if {a.ticker} ends flat, so a Hold on {a.ticker} is a weaker reason to keep {v.fund}.</p>}
        <div className={`tr-summary${r.cls === 'ok' ? ' good' : ''}`}>
          <div className="tr-summary-head"><Lightbulb size={16} weight="fill" /> <b>{a.summary.headline}</b></div>
          {a.summary.bullets.length > 0 && <ul>{a.summary.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>}
          {a.summary.next && <p className="tr-next"><b>What to do:</b> {a.summary.next}</p>}
        </div>
        <h3 style={{ marginTop: 24 }}>What each agent said</h3>
        <div className="tr-reports">
          {REPORTS.filter(x => a.reports[x.key]?.trim()).map((x, i) => (
            <details key={a.id + x.key} className="tr-report" open={i === 0}>
              <summary><b>{x.title}</b> <span className="muted small">{x.who}</span></summary>
              <div className="md"><ReactMarkdown remarkPlugins={[remarkGfm]}>{maskText(a.reports[x.key])}</ReactMarkdown></div>
            </details>
          ))}
        </div>
      </>}
      <div className="tr-reports" style={{ marginTop: 8 }}>
        <details key={a.id + 'setup'} className="tr-report">
          <summary><b>How this run was set up</b> <span className="muted small">analysts, depth, models, what the agents knew</span></summary>
          <dl className="tr-setup">
            <dt>Analysts</dt><dd>{req?.analysts?.length ? req.analysts.map(x => ANALYST_LABEL[x] ?? x).join(', ') : String((a.settings as any)?.analysts ?? '–')}</dd>
            <dt>Debate</dt><dd>{req ? `${DEPTH_LABEL[req.depth] ?? req.depth} (${req.depth} round${req.depth > 1 ? 's' : ''})` : `${(a.settings as any)?.max_debate_rounds ?? '–'} round(s)`}</dd>
            <dt>Models</dt><dd>{a.settings ? `${(a.settings as any).quick_think_llm} for analysts, ${(a.settings as any).deep_think_llm} for managers` : '–'}</dd>
            {v && <><dt>Researched</dt><dd>{a.ticker} instead of {v.fund} ({v.leverage}x {v.direction})</dd></>}
            <dt>Your portfolio</dt><dd>{!req ? '–' : !req.portfolio ? 'Not shared' : `${req.portfolio.currency} ${fig(req.portfolio.cash.toLocaleString())} cash; ${req.portfolio.positions.length ? req.portfolio.positions.map(p => `${fig(Math.abs(p.quantity).toLocaleString())} ${p.ticker}${p.quantity < 0 ? ' short' : ''}${p.average_price ? ` at ${p.average_price.toFixed(2)}` : ''}`).join(', ') : 'no position'}`}</dd>
            {a.settings && (a.settings as any).version && <><dt>Framework</dt><dd>TradingAgents {(a.settings as any).version}</dd></>}
          </dl>
        </details>
        {a.log && a.log.length > 0 && (
          <details key={a.id + 'log'} className="tr-report">
            <summary><b>Steps the agents took</b> <span className="muted small">{a.log.length} steps</span></summary>
            <ol className="tr-steps" style={{ paddingBottom: 12 }}>{a.log.map((l, i) => <li key={i}>{l}</li>)}</ol>
          </details>
        )}
      </div>
      {runs.length > 1 && (
        <>
          <h3 style={{ marginTop: 24 }}>Every run on {a.symbol ?? a.ticker} <span className="muted small">({runs.length})</span></h3>
          <div className="tr-past">{runs.map(p => (
            <button key={p.id} className={`tr-run${p.id === a.id ? ' on' : ''}`} onClick={() => onOpen(p.id)} aria-current={p.id === a.id}>
              <span className="muted num">{fmtWhen(p.finishedAt)}</span>
              {p.status === 'failed' ? <span className="tag mini bad">Stopped</span> : <span className={`tag mini ${RATING[p.rating!].cls}`}>{p.rating}</span>}
              <span className="tr-run-h">{p.status === 'failed' ? p.error : p.headline}</span>
            </button>
          ))}</div>
        </>
      )}
    </div>
  )
}

/** Every research run on every stock, newest first; open any of them in full. */
function History({ runs, openId, onOpen }: { runs: RunSummary[]; openId?: string; onOpen: (symbol: string, id: string) => void }) {
  const [limit, setLimit] = useState(15)
  return (
    <div className="card">
      <h3><ClockCounterClockwise size={16} /> Research history</h3>
      <p className="sub">Every run the agents have done, with all its reports. {runs.length} run{runs.length === 1 ? '' : 's'} on {new Set(runs.map(r => r.symbol)).size} stock{new Set(runs.map(r => r.symbol)).size === 1 ? '' : 's'}.</p>
      <div className="tablewrap"><table className="tr-hist">
        <thead><tr><th>When</th><th>Stock</th><th>Rating</th><th>Summary</th><th className="r">Took</th></tr></thead>
        <tbody>{runs.slice(0, limit).map(r => (
          <tr key={r.symbol + r.id} className={r.id === openId ? 'on' : ''} onClick={() => onOpen(r.symbol, r.id)} style={{ cursor: 'pointer' }}>
            <td className="num">{fmtWhen(r.finishedAt)}</td>
            <td><b>{r.symbol}</b>{r.via && <span className="muted small"> via {r.ticker}</span>}</td>
            <td>{r.status === 'failed' ? <span className="tag mini bad">Stopped</span> : <><span className={`tag mini ${RATING[r.actionRating!].cls}`}>{r.actionRating}</span>{r.via && r.actionRating !== r.rating && <span className="muted small"> ({r.ticker} {r.rating})</span>}</>}</td>
            <td className="tr-hist-h">{r.status === 'failed' ? <span className="muted">{r.error}</span> : r.headline}</td>
            <td className="r num muted">{fmtDur(r.seconds)}</td>
          </tr>
        ))}</tbody>
      </table></div>
      {runs.length > limit && <button className="btn" style={{ marginTop: 12 }} onClick={() => setLimit(l => l + 25)}>Show more ({runs.length - limit} older)</button>}
    </div>
  )
}
