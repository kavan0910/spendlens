import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { CheckCircle, CircleNotch, ClockCounterClockwise, Couch as CouchIcon, WarningCircle } from '@phosphor-icons/react'
import { positions as toPositions } from './lib/invest'
import { useInvest } from './lib/useInvest'
import { seedFromHoldings } from './lib/trading/holdings'
import { couch, VERDICT, type CouchHealth, type CouchJob, type CouchRun, type CouchSummary, type Holding } from './lib/couch'
import { fig, maskText } from './lib/privacy'

/**
 * Couch Investor agent: a Claude Code subagent built from every video of the Couch Investor YouTube channel (2020-2026).
 * Ask about a ticker and it answers the way Neil would, using his own past calls, live market data and the latest news.
 * Deep link: #couch/NBIS. Research only.
 */

const fromHash = () => decodeURIComponent(location.hash.split('/')[1] ?? '').toUpperCase()
const fmtWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const fmtDur = (s: number) => s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`

export default function Couch() {
  const [health, setHealth] = useState<CouchHealth | null>(null)
  const [input, setInput] = useState(fromHash)
  const [question, setQuestion] = useState('')
  const [useHolding, setUseHolding] = useState(true)
  const [job, setJob] = useState<CouchJob | null>(null)
  const [shown, setShown] = useState<CouchRun | null>(null)
  const [runs, setRuns] = useState<CouchSummary[]>([])
  const [err, setErr] = useState('')
  const poll = useRef(0)
  const running = !!job && !job.finishedAt

  // Real brokerage holdings (when connected), so the agent knows whether you own the stock and how much.
  const inv = useInvest(0)
  const holdings = useMemo(() => {
    const pos = inv.data ? toPositions(inv.data.items) : []
    const seed = seedFromHoldings(pos)
    const stocks = pos.filter(p => !p.isCash)
    const ccys = new Set(stocks.map(p => p.currency))
    const total = ccys.size === 1 ? stocks.reduce((s, p) => s + p.value, 0) : 0
    const map: Record<string, Holding> = {}
    for (const s of seed.positions) {
      const value = stocks.filter(p => p.ticker && (s.symbol === p.ticker.toUpperCase() || s.symbol.startsWith(p.ticker.toUpperCase()))).reduce((a, p) => a + p.value, 0)
      map[s.symbol] = { qty: s.qty, avgCost: s.avgCost, currency: s.currency, weightPct: total > 0 ? (value / total) * 100 : null, name: s.name }
      const bare = s.symbol.split('.')[0]
      if (!map[bare]) map[bare] = map[s.symbol]
    }
    return map
  }, [inv.data])
  const sym = input.trim().toUpperCase()
  const held = holdings[sym] ?? null

  const loadRuns = useCallback(() => { couch.runs().then(r => setRuns(r.runs)).catch(() => {}) }, [])
  const open = useCallback(async (id: string) => {
    try { setShown((await couch.run(id)).run); setErr('') } catch (e) { setErr((e as Error).message) }
  }, [])

  useEffect(() => {
    couch.health().then(h => { setHealth(h); if (h.job) setJob(h.job) }).catch(e => setErr((e as Error).message))
    loadRuns()
  }, [loadRuns])
  // Show the newest run for the deep-linked ticker.
  useEffect(() => {
    const s = fromHash()
    if (!s) return
    couch.runs(s).then(r => { const d = r.runs.find(x => x.status === 'done'); if (d) void open(d.id) }).catch(() => {})
  }, [open])
  // Poll while a run is going.
  useEffect(() => {
    if (!running) return
    window.clearInterval(poll.current)
    poll.current = window.setInterval(async () => {
      try {
        const { job: j } = await couch.job()
        setJob(j)
        if (j?.finishedAt) { window.clearInterval(poll.current); loadRuns(); if (j.result) setShown(j.result) }
      } catch { /* keep polling */ }
    }, 2000)
    return () => window.clearInterval(poll.current)
  }, [running, loadRuns])

  const ask = async (override?: string) => {
    const s = (override ?? input).trim().toUpperCase()
    if (!s) return
    setErr('')
    history.replaceState(null, '', `#couch/${encodeURIComponent(s)}`)
    try { setJob((await couch.analyze(s, question, useHolding ? holdings[s] ?? null : null)).job) } catch (e) { setErr((e as Error).message) }
  }

  return (
    <div className="mk">
      <div className="inv-head"><div><div className="eyebrow">Couch Investor</div><h1>What would Neil do?</h1></div></div>

      <div className="card">
        <div className="mk-head">
          <div><h3><CouchIcon size={16} /> Ask the Couch Investor agent about a stock</h3>
            <p className="sub">An AI agent trained on every video of the Couch Investor YouTube channel (2,356 videos, 2020 to 2026). It checks Neil's own past calls and trades on the stock, pulls live prices and fundamentals, reads the latest news, and gives the verdict he would most likely give, in his words. A run takes about 1 to 3 minutes.</p></div>
        </div>
        <form className="tr-form" onSubmit={e => { e.preventDefault(); void ask() }}>
          <input type="text" value={input} onChange={e => setInput(e.target.value)} placeholder="Ticker: NBIS, SOFI, GOOGL" aria-label="Ticker" autoCapitalize="characters" spellCheck={false} list="couch-symbols" />
          <datalist id="couch-symbols">{Object.keys(holdings).filter(k => !k.includes('.') || k.endsWith('.TO')).map(s => <option key={s} value={s} />)}</datalist>
          <button type="button" className={`tr-toggle${useHolding ? ' on' : ''}`} role="switch" aria-checked={useHolding} onClick={() => setUseHolding(v => !v)} title="Tell the agent how many shares you own and your average cost">
            <span className="switch-mini"><i /></span>Use my holding
          </button>
          <button className="btn primary" type="submit" disabled={running || !sym || health?.agentReady === false}><CouchIcon size={15} /> {running ? 'Thinking…' : 'Ask Neil'}</button>
        </form>
        <input className="couch-q" type="text" value={question} onChange={e => setQuestion(e.target.value)} maxLength={500} placeholder="Optional question, e.g. Should I add after this drop? Is $80 a good entry?" aria-label="Your question" />
        {sym && useHolding && <p className="muted small">{held ? <>You own <b>{fig(held.qty.toLocaleString())}</b> {sym}{held.avgCost ? <> at {fig(held.avgCost.toFixed(2))} {held.currency}</> : null}{held.weightPct != null ? <>, about {held.weightPct.toFixed(1)}% of your portfolio</> : null}. The agent will take that into account.</> : <>No {sym} found in your connected holdings, so the agent will treat it as a new position.</>}</p>}
        {health && !health.agentReady && <p className="act-err" role="alert">The Couch Investor agent was not found in {health.agentDir}. Set COUCH_AGENT_DIR in .env.local to its folder and restart SpendLens.</p>}
        {health && health.agentReady && !health.cliReady && <p className="act-err" role="alert">Claude Code was not found on this Mac. If it is installed, it may be updating; try again in a moment. Otherwise install it (claude.ai/code) and sign in once, or set COUCH_CLAUDE_BIN.</p>}
        {err && <p className="act-err" role="alert">{err}</p>}
        {job && <JobPanel job={job} />}
      </div>

      {shown && <Result r={shown} />}
      {runs.length > 0 && <History runs={runs} openId={shown?.id} onOpen={id => void open(id)} />}
      <p className="disclaimer">Research only: nothing here places orders. This agent imitates one YouTuber's public commentary using an AI model; it can be wrong and is not investment advice. Runs on the Claude Code subscription signed in on this Mac.</p>
    </div>
  )
}

function JobPanel({ job }: { job: CouchJob }) {
  const done = !!job.finishedAt, failed = !!job.error
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { if (done) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [done])
  const secs = Math.max(0, Math.round(((done ? new Date(job.finishedAt!).getTime() : now) - new Date(job.startedAt).getTime()) / 1000))
  const steps = job.log.slice(-8)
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
    </div>
  )
}

function Result({ r }: { r: CouchRun }) {
  if (r.status === 'failed') return <div className="card" id="couch-result"><h3>{r.symbol}</h3><p className="act-err">{r.error}</p></div>
  const v = r.verdict ? VERDICT[r.verdict] : null
  return (
    <div className="card" id="couch-result">
      <div className="mk-head">
        <div>
          <h3>{r.symbol} {r.verdict && <span className={`tag ${v!.cls}`}>{r.verdict}</span>} {r.conviction && <span className="muted small">{r.conviction} conviction</span>}</h3>
          <p className="sub">{v ? `${v.plain}. ` : ''}{fmtWhen(r.finishedAt)} · took {fmtDur(r.seconds)}{r.holding ? ` · knew you own ${fig(r.holding.qty.toLocaleString())} shares` : ''}{r.question ? ` · asked: "${r.question}"` : ''}</p>
        </div>
      </div>
      {r.headline && <p className="couch-headline">{r.headline}</p>}
      {r.bullets.length > 0 && <ul className="couch-bullets">{r.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>}
      {(r.buyZone || r.whatWouldChange) && (
        <dl className="tr-setup">
          {r.buyZone && <><dt>Buy zone</dt><dd>{r.buyZone}</dd></>}
          {r.whatWouldChange && <><dt>What would change his mind</dt><dd>{r.whatWouldChange}</dd></>}
        </dl>
      )}
      {r.error && <p className="muted small">{r.error}</p>}
      {r.report && (
        <details className="tr-report" open={!r.headline}>
          <summary><b>Neil's full answer</b> <span className="muted small">with his past calls and the numbers he used</span></summary>
          <div className="md"><ReactMarkdown remarkPlugins={[remarkGfm]}>{maskText(r.report)}</ReactMarkdown></div>
        </details>
      )}
      {r.log.length > 0 && (
        <details className="tr-report">
          <summary><b>What the agent checked</b> <span className="muted small">{r.log.length} steps</span></summary>
          <ol className="tr-steps" style={{ paddingBottom: 12 }}>{r.log.map((l, i) => <li key={i}>{l}</li>)}</ol>
        </details>
      )}
    </div>
  )
}

function History({ runs, openId, onOpen }: { runs: CouchSummary[]; openId?: string; onOpen: (id: string) => void }) {
  const [limit, setLimit] = useState(15)
  return (
    <div className="card">
      <h3><ClockCounterClockwise size={16} /> Past answers</h3>
      <div className="tablewrap"><table className="tr-hist">
        <thead><tr><th>When</th><th>Stock</th><th>Verdict</th><th>Summary</th><th className="r">Took</th></tr></thead>
        <tbody>{runs.slice(0, limit).map(r => (
          <tr key={r.id} className={r.id === openId ? 'on' : ''} onClick={() => onOpen(r.id)} style={{ cursor: 'pointer' }}>
            <td className="num">{fmtWhen(r.finishedAt)}</td>
            <td><b>{r.symbol}</b></td>
            <td>{r.status === 'failed' ? <span className="tag mini bad">Stopped</span> : r.verdict ? <span className={`tag mini ${VERDICT[r.verdict].cls}`}>{r.verdict}</span> : <span className="tag mini warn">No call</span>}</td>
            <td className="tr-hist-h">{r.status === 'failed' ? <span className="muted">{r.error}</span> : r.headline}</td>
            <td className="r num muted">{fmtDur(r.seconds)}</td>
          </tr>
        ))}</tbody>
      </table></div>
      {runs.length > limit && <button className="btn" style={{ marginTop: 12 }} onClick={() => setLimit(l => l + 25)}>Show more ({runs.length - limit} older)</button>}
    </div>
  )
}
