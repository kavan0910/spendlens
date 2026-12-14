import { useCallback, useEffect, useState } from 'react'
import { ArrowSquareOut } from '@phosphor-icons/react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { big, markets, pct, px, type Forecast } from '../lib/markets/api'

const growth = (from: number | null, to: number | null) => (from == null || to == null || !from ? null : ((to - from) / Math.abs(from)) * 100)

const edge = (p: number) => (p < 15 ? 'edge-l' : p > 85 ? 'edge-r' : '')   // keep labels inside the card near either end

/** Low to high analyst target range with the current price and the average marked on it. */
function TargetBar({ f }: { f: Forecast }) {
  const { low, average, high, upsidePct } = f.priceTarget
  const pts = [low, average, high, f.price.current].filter((v): v is number => v != null)
  if (pts.length < 2) return <p className="muted">Price target estimates are not available for this symbol.</p>
  const min = Math.min(...pts), span = Math.max(...pts) - min || 1
  const at = (v: number | null) => (v == null ? null : ((v - min) / span) * 100)
  const now = at(f.price.current), avg = at(average)
  return (
    <>
      <div className="mk-tgt-head">
        <div><span className="tiny muted">Average target</span><b className="mk-big">{px(average, f.currency)}</b></div>
        <div className="r"><span className="tiny muted">Implied change</span><b className={`mk-big ${upsidePct != null && upsidePct >= 0 ? 'up' : 'down'}`}>{pct(upsidePct)}</b></div>
      </div>
      <div className="mk-range" aria-hidden>
        <div className="mk-track" />
        {avg != null && <div className={`mk-mark above ${edge(avg)}`} style={{ left: `${avg}%` }}><span>Avg {px(average, f.currency)}</span></div>}
        {now != null && <div className={`mk-mark below ${edge(now)}`} style={{ left: `${now}%` }}><span>Now {px(f.price.current, f.currency)}</span></div>}
      </div>
      <div className="mk-tgt-ends tiny muted"><span>Low {px(low, f.currency)}</span><span>High {px(high, f.currency)}</span></div>
      <div className="stats"><div className="stat"><span>Low</span><b>{px(low, f.currency)}</b></div><div className="stat"><span>Median</span><b>{px(f.priceTarget.median, f.currency)}</b></div><div className="stat"><span>Average</span><b>{px(average, f.currency)}</b></div><div className="stat"><span>High</span><b>{px(high, f.currency)}</b></div></div>
    </>
  )
}

/** Strong Sell to Strong Buy speedometer plus the buy / hold / sell split. */
function Gauge({ f }: { f: Forecast }) {
  const { mark, buy, hold, sell, total, label } = f.rating
  const cx = 130, cy = 124, r = 96
  const polar = (deg: number, rad = r) => [cx + rad * Math.cos((deg * Math.PI) / 180), cy - rad * Math.sin((deg * Math.PI) / 180)]
  const arc = (a: number, b: number) => { const [x1, y1] = polar(a), [x2, y2] = polar(b); return `M ${x1} ${y1} A ${r} ${r} 0 0 ${a > b ? 1 : 0} ${x2} ${y2}` }
  const segs = [[180, 144, 'var(--bad)'], [144, 108, 'var(--accent)'], [108, 72, 'var(--chart-muted)'], [72, 36, 'var(--info)'], [36, 0, 'var(--good)']] as const
  const [nx, ny] = polar(mark != null ? 180 * ((mark - 1) / 4) : 90, r - 18)   // mark 1 = Strong Buy (right), 5 = Strong Sell (left)
  const b = buy ?? 0, h = hold ?? 0, s = sell ?? 0, sum = b + h + s || 1
  return (
    <>
      <svg viewBox="0 0 260 150" className="mk-gauge" role="img" aria-label={`Analyst rating: ${label}`}>
        {segs.map(([a, z, c]) => <path key={a} d={arc(a, z)} fill="none" stroke={c} strokeWidth={16} strokeLinecap="round" opacity={0.85} />)}
        {mark != null && <><line x1={cx} y1={cy} x2={nx} y2={ny} stroke="var(--text)" strokeWidth={3} strokeLinecap="round" /><circle cx={cx} cy={cy} r={6} fill="var(--text)" /></>}
      </svg>
      <div className="mk-gauge-label"><b>{label}</b><small className="muted">{total ? `Based on ${total} analyst ratings` : 'Analyst ratings unavailable'}{mark != null ? ` · score ${mark.toFixed(2)}/5` : ''}</small></div>
      <div className="mk-split" aria-hidden><i style={{ width: `${(b / sum) * 100}%`, background: 'var(--good)' }} /><i style={{ width: `${(h / sum) * 100}%`, background: 'var(--subtle)' }} /><i style={{ width: `${(s / sum) * 100}%`, background: 'var(--bad)' }} /></div>
      <div className="mk-split-legend tiny"><span className="up">{b} buy</span><span className="muted">{h} hold</span><span className="down">{s} sell</span></div>
    </>
  )
}

function Estimates({ title, repQ, estQ, repY, estY, ccy, money }: { title: string; repQ: number | null; estQ: number | null; repY: number | null; estY: number | null; ccy: string; money: boolean }) {
  const fmt = (v: number | null | undefined) => (money ? big(v, ccy) : px(v, ccy))
  const data = [{ name: 'Quarterly', Reported: repQ, Estimate: estQ }, { name: 'Annual', Reported: repY, Estimate: estY }]
  const gq = growth(repQ, estQ), gy = growth(repY, estY)
  return (
    <div className="card">
      <h3>{title}</h3>
      <div style={{ height: 224 }}>
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 12, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--line)" vertical={false} />
            <XAxis dataKey="name" tick={{ fill: 'var(--muted)', fontSize: 12 }} axisLine={false} tickLine={false} />
            <YAxis tick={{ fill: 'var(--muted)', fontSize: 12 }} axisLine={false} tickLine={false} width={64} tickFormatter={v => (money ? big(Number(v), ccy) : Number(v).toFixed(2))} />
            <Tooltip cursor={{ fill: 'var(--cursor)' }} contentStyle={{ background: 'var(--s2)', border: '1px solid var(--line-hover)', borderRadius: 8 }} formatter={(v) => fmt(Number(v))} />
            <Bar dataKey="Reported" fill="var(--info)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
            <Bar dataKey="Estimate" fill="var(--accent)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="key"><span><i className="dot-sw" style={{ background: 'var(--info)', display: 'inline-block', marginRight: 6 }} />Reported</span><span><i className="dot-sw" style={{ background: 'var(--accent)', display: 'inline-block', marginRight: 6 }} />Estimate</span></div>
      <div className="mk-est">
        {([['Next quarter (est.)', estQ, repQ, gq], ['Next year (est.)', estY, repY, gy]] as const).map(([label, est, rep, g]) => (
          <div key={label} className="mk-estbox"><span className="tiny muted">{label}</span><div><b>{fmt(est)}</b>{g != null && <span className={g >= 0 ? 'up' : 'down'}> {pct(g)}</span>}</div><span className="tiny muted">vs reported {fmt(rep)}</span></div>
        ))}
      </div>
    </div>
  )
}

export default function ForecastView({ symbol: initial, onSymbol }: { symbol: string; onSymbol: (s: string) => void }) {
  const [query, setQuery] = useState(initial)
  const [f, setF] = useState<Forecast | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(async (raw: string) => {
    const s = raw.trim().toUpperCase()
    if (!s) return
    setLoading(true); setErr('')
    try { setF((await markets.forecast(s)).forecast); onSymbol(s) } catch (e) { setErr((e as Error).message); setF(null) } finally { setLoading(false) }
  }, [onSymbol])
  useEffect(() => { if (initial) { setQuery(initial); void load(initial) } }, [initial]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="mk-stack">
      <div className="card">
        <div className="mk-head">
          <div><h3>Stock forecast</h3><p className="sub">Analyst price targets, rating consensus and revenue / EPS estimates from TradingView for any listed ticker.</p></div>
          {f && <a className="btn" href={f.sourceUrl} target="_blank" rel="noreferrer"><ArrowSquareOut size={15} /> TradingView</a>}
        </div>
        <form className="tools" onSubmit={e => { e.preventDefault(); void load(query) }}>
          <input type="text" value={query} onChange={e => setQuery(e.target.value)} placeholder="AXON, NVDA, SHOP.TO" aria-label="Ticker" autoCapitalize="characters" spellCheck={false} />
          <button className="btn primary" type="submit" disabled={loading || !query.trim()}>{loading ? 'Loading…' : 'Get forecast'}</button>
        </form>
        {err && <p className="act-err" role="alert">{err}</p>}
      </div>
      {f && (
        <>
          <div className="card">
            <h3>{f.name}</h3><p className="sub">{f.exchange}:{f.symbol} · {f.currency}</p>
            <div className="stats">
              <div className="stat"><span>Current price</span><b>{px(f.price.current, f.currency)}</b></div>
              <div className="stat"><span>Average target</span><b>{px(f.priceTarget.average, f.currency)}</b><small>{f.priceTarget.estimatesNum ? `${f.priceTarget.estimatesNum} estimates` : ''}</small></div>
              <div className="stat"><span>Implied upside</span><b className={f.priceTarget.upsidePct != null && f.priceTarget.upsidePct >= 0 ? 'up' : 'down'}>{pct(f.priceTarget.upsidePct)}</b></div>
              <div className="stat"><span>52-week range</span><b>{px(f.price.week52Low, f.currency)} – {px(f.price.week52High, f.currency)}</b></div>
            </div>
          </div>
          <div className="mk-two">
            <div className="card"><h3>Analyst price target</h3><p className="sub">12-month forecast range against the current price.</p><TargetBar f={f} /></div>
            <div className="card"><h3>Analyst rating</h3><p className="sub">Consensus across covering analysts.</p><Gauge f={f} /></div>
          </div>
          <div className="mk-two">
            <Estimates title="Revenue forecast" repQ={f.revenue.lastQuarter} estQ={f.revenue.nextQuarterEstimate} repY={f.revenue.lastYear} estY={f.revenue.nextYearEstimate} ccy={f.currency} money />
            <Estimates title="EPS forecast" repQ={f.eps.lastQuarter} estQ={f.eps.nextQuarterEstimate} repY={f.eps.lastYear} estY={f.eps.nextYearEstimate} ccy={f.currency} money={false} />
          </div>
        </>
      )}
    </div>
  )
}
