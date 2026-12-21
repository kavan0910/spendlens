import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowsClockwise, Briefcase, CopySimple, Lightning, Trash, UsersThree } from '@phosphor-icons/react'
import { positions as toPositions } from './lib/invest'
import { useInvest } from './lib/useInvest'
import { seedFromHoldings } from './lib/trading/holdings'
import { RATING, trading, type FollowRule, type Latest, type PaperPositionRow, type Portfolio } from './lib/trading/api'
import { amt, fig, usePrivacy } from './lib/privacy'

/**
 * Paper trading on top of the user's real portfolio: holdings are copied (quantity and average cost) into a
 * simulated account, each position shows the trading agents' latest rating, and orders fill at live prices.
 * Nothing here talks to a broker.
 */
const STALE_DAYS = 7

export default function PaperPortfolio({ base, onAsk, onOpen, latest, followRule, busy }: { base: string; onAsk: (symbol: string) => void; onOpen: (symbol: string) => void; latest: Record<string, Latest>; followRule?: FollowRule; busy: boolean }) {
  const inv = useInvest(0)
  const holdings = useMemo(() => (inv.data ? toPositions(inv.data.items) : []), [inv.data])
  const seed = useMemo(() => seedFromHoldings(holdings), [holdings])
  const [pf, setPf] = useState<Portfolio | null>(null)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [working, setWorking] = useState('')
  const [ticket, setTicket] = useState({ symbol: '', qty: '' })
  const [startCash, setStartCash] = useState('10000')
  const qtyRef = useRef<HTMLInputElement>(null)

  const money = useMemo(() => { try { const f = new Intl.NumberFormat(undefined, { style: 'currency', currency: base }); return (n: number) => amt(f.format(n)) } catch { return (n: number) => amt(n.toFixed(2)) } }, [base])
  usePrivacy()
  const px = (n: number | null, ccy: string) => { if (n == null) return '–'; try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: ccy, maximumFractionDigits: n < 1 ? 4 : 2 }).format(n) } catch { return n.toFixed(2) } }
  const signed = (n: number) => `${n >= 0 ? '+' : '−'}${money(Math.abs(n))}`

  const load = useCallback(async () => { try { setPf(await trading.portfolio()); setErr('') } catch (e) { setErr((e as Error).message) } }, [])
  useEffect(() => { void load() }, [load])

  const act = async (key: string, fn: () => Promise<Portfolio & { note?: string; trade?: unknown }>) => {
    setWorking(key); setErr(''); setNote('')
    try { const r = await fn(); setPf(r); if (r.note) setNote(r.note) } catch (e) { setErr((e as Error).message) } finally { setWorking('') }
  }
  const copyHoldings = () => act('seed', () => trading.seed(base, seed.positions, seed.cash))
  const resync = () => { if (confirm('Replace the paper account with a fresh copy of your real holdings? Paper trades so far are archived.')) void copyHoldings() }
  const reset = () => { if (confirm('Close the paper account? It is archived on the server, and you can start again from your holdings.')) void act('reset', () => trading.reset()) }
  const order = (side: 'buy' | 'sell') => {
    const sym = ticket.symbol.trim().toUpperCase(), qty = Number(ticket.qty)
    if (!sym || !(qty > 0)) { setErr('Enter a ticker and a quantity'); return }
    void act(side, () => trading.order(sym, side, qty)).then(() => setTicket(t => ({ ...t, qty: '' })))
  }
  const prefill = (p: PaperPositionRow, side: 'buy' | 'sell') => { setTicket({ symbol: p.symbol, qty: side === 'sell' ? String(p.qty) : '' }); setTimeout(() => qtyRef.current?.focus(), 0) }

  if (!pf) return <div className="card pf"><h3>Your portfolio</h3><p className="sub">{err || 'Loading the paper account…'}</p></div>

  // ---------- no paper account yet: offer to copy the real portfolio ----------
  if (!pf.account) {
    const cashTotal = seed.cash.reduce((a, c) => a + c.amount, 0)
    return (
      <div className="card pf">
        <div className="card-head"><div><h3><Briefcase size={16} /> Paper trade your real portfolio</h3>
          <p className="sub">Copy your current holdings, with the same quantities and average costs, into a simulated account. Then ask the trading agents about each holding, follow their rating, or place practice orders at live prices. Nothing reaches your broker.</p></div></div>
        {inv.loading && !inv.data ? <p className="muted">Loading your holdings…</p> : seed.positions.length === 0 ? (
          <p className="muted">{inv.error || 'No holdings with a ticker were found. Connect a brokerage under Accounts, or start an empty paper account below.'}</p>
        ) : (
          <>
            <div className="tablewrap"><table>
              <thead><tr><th>Holding</th><th className="r">Quantity</th><th className="r">Average cost <span className="muted small">(listing currency)</span></th></tr></thead>
              <tbody>{seed.positions.map(p => (
                <tr key={p.symbol}><td><b>{p.symbol}</b> <span className="muted small">{p.name}</span></td><td className="r num">{fig(+p.qty.toFixed(4))}</td><td className="r num">{p.avgCost != null ? fig(p.avgCost.toLocaleString(undefined, { maximumFractionDigits: p.avgCost < 1 ? 4 : 2 })) : <span className="muted">today's price</span>}</td></tr>
              ))}</tbody>
            </table></div>
            <p className="muted small" style={{ marginTop: 8 }}>
              {seed.positions.length} positions{cashTotal > 0 ? ` plus ${seed.cash.map(c => px(c.amount, c.currency)).join(' + ')} cash` : ''}.
              {seed.skipped.length > 0 && ` Skipped (options or no ticker): ${seed.skipped.join(', ')}.`} Holdings without a cost basis start at today's price.
            </p>
          </>
        )}
        {err && <p className="act-err" role="alert">{err}</p>}
        <div className="pf-ticket">
          <button className="btn primary" disabled={!!working || seed.positions.length === 0} onClick={copyHoldings}><CopySimple size={15} /> {working === 'seed' ? 'Copying…' : 'Copy my holdings to paper'}</button>
          <span className="muted small">or</span>
          <input type="number" min={0} step={100} value={startCash} onChange={e => setStartCash(e.target.value)} aria-label={`Starting cash in ${base}`} style={{ width: 130 }} />
          <button className="btn" disabled={!!working} onClick={() => act('seed', () => trading.seed(base, [], [], Number(startCash) || 0))}>Start empty in {base}</button>
        </div>
      </div>
    )
  }

  // ---------- paper account ----------
  const a = pf.account, t = pf.totals!, rows = pf.positions ?? []
  return (
    <div className="card pf">
      <div className="card-head">
        <div><h3><Briefcase size={16} /> Your portfolio · paper</h3>
          <p className="sub">Started {new Date(a.startedAt).toLocaleDateString()} {a.seededFrom === 'holdings' ? 'from your real holdings' : 'empty'}. Live prices, 0.05% slippage per fill, values in {a.base}. Simulated only.</p></div>
        <div className="pf-actions">
          {seed.positions.length > 0 && <button className="btn" onClick={resync} disabled={!!working} title="Replace with a fresh copy of your real holdings"><ArrowsClockwise size={15} /> Re-sync holdings</button>}
          <button className="btn icon-btn" onClick={reset} disabled={!!working} title="Close the paper account" aria-label="Close the paper account"><Trash size={15} /></button>
        </div>
      </div>

      <div className="stats">
        <div className="stat"><span>Paper value</span><b>{money(t.equity)}</b><small>started at {money(a.startValue)}</small></div>
        <div className="stat"><span>Since start</span><b className={t.pl >= 0 ? 'up' : 'down'}>{signed(t.pl)}</b><small>{t.plPct != null ? `${(t.plPct * 100).toFixed(2)}%` : '–'}</small></div>
        <div className="stat"><span>Today</span><b className={t.day >= 0 ? 'up' : 'down'}>{signed(t.day)}</b><small>vs previous close</small></div>
        <div className="stat"><span>Cash</span><b>{money(t.cash)}</b><small>{money(t.invested)} invested</small></div>
      </div>

      <form className="pf-ticket" onSubmit={e => { e.preventDefault(); order('buy') }}>
        <input type="text" value={ticket.symbol} onChange={e => setTicket(x => ({ ...x, symbol: e.target.value }))} placeholder="Ticker, e.g. AAPL or XEQT.TO" aria-label="Ticker" list="pf-symbols" autoCapitalize="characters" spellCheck={false} />
        <datalist id="pf-symbols">{rows.map(p => <option key={p.symbol} value={p.symbol} />)}</datalist>
        <input ref={qtyRef} type="number" min={0} step="any" value={ticket.qty} onChange={e => setTicket(x => ({ ...x, qty: e.target.value }))} placeholder="Qty" aria-label="Quantity" style={{ width: 110 }} />
        <button className="btn primary" type="submit" disabled={!!working}>{working === 'buy' ? 'Buying…' : 'Paper buy'}</button>
        <button className="btn" type="button" disabled={!!working} onClick={() => order('sell')}>{working === 'sell' ? 'Selling…' : 'Paper sell'}</button>
      </form>
      {err && <p className="act-err" role="alert">{err}</p>}
      {note && <p className="muted small" role="status">{note}</p>}

      <div className="tablewrap"><table className="pf-table">
        <thead><tr><th>Position</th><th className="r">Qty</th><th className="r">Avg cost</th><th className="r">Price</th><th className="r">Value</th><th className="r">P&amp;L</th><th>Agents' view</th><th /></tr></thead>
        <tbody>{rows.map(p => {
          const view = latest[p.symbol]
          const age = view ? (Date.now() - new Date(view.finishedAt).getTime()) / 86_400_000 : Infinity
          const rule = view && view.rating !== 'REVIEW' ? followRule?.[view.rating] : undefined
          return (
            <tr key={p.symbol}>
              <td><b>{p.symbol}</b>{p.name && <div className="muted small pf-name">{p.name}</div>}</td>
              <td className="r num">{+p.qty.toFixed(4)}</td>
              <td className="r num">{px(p.avgCost, p.currency)}</td>
              <td className="r num">{px(p.price, p.currency)}</td>
              <td className="r num">{p.value != null ? money(p.value) : '–'}</td>
              <td className={`r num ${p.pl == null ? '' : p.pl >= 0 ? 'up' : 'down'}`}>{p.pl != null ? signed(p.pl) : '–'}{p.plPct != null && <div className="small">{(p.plPct * 100).toFixed(1)}%</div>}</td>
              <td className="pf-sig">
                {view ? <>
                    <button className="linkish" onClick={() => onOpen(p.symbol)} title={view.headline}><span className={`tag ${RATING[view.rating].cls}`}>{view.rating}</span></button>
                    <div className="muted small">{view.via ? `via ${view.ticker}` : RATING[view.rating].plain} · {new Date(view.finishedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}{age > STALE_DAYS && <span className="pf-warn"> · old</span>}</div>
                    {age > 1 && <div><button className="linkish small" onClick={() => onAsk(p.symbol)} disabled={busy}><UsersThree size={11} /> Ask again</button></div>}
                  </>
                  : <><span className="tag">Not asked yet</span>
                      <div><button className="linkish small" onClick={() => onAsk(p.symbol)} disabled={busy}><UsersThree size={11} /> Ask the agents</button></div></>}
              </td>
              <td className="pf-row-actions">
                <button className="btn" disabled={!!working || !rule} title={rule ? `${view!.rating}: ${rule.words}` : 'Ask the agents first'} onClick={() => { if (!confirm(`${view!.via ? `The agents rated ${view!.ticker} (what ${p.symbol} tracks) ${view!.analysed}, so ${p.symbol} is ${view!.rating}` : `The agents rated ${p.symbol} ${view!.rating}`} on ${new Date(view!.finishedAt).toLocaleDateString()}${age > STALE_DAYS ? ' (more than a week ago)' : ''}. Following it in your paper account will ${rule!.words}. Continue?`)) return; void act('f' + p.symbol, () => trading.follow(p.symbol)) }}><Lightning size={14} /> {working === 'f' + p.symbol ? '…' : 'Follow'}</button>
                <button className="btn" onClick={() => prefill(p, 'buy')} title="Paper buy more">Buy</button>
                <button className="btn" onClick={() => prefill(p, 'sell')} title="Paper sell">Sell</button>
              </td>
            </tr>
          )
        })}</tbody>
      </table></div>
      {rows.length === 0 && <p className="muted">No paper positions. Buy something above, or re-sync from your holdings.</p>}

      {a.trades.length > 0 && (
        <details className="tr-params" open={a.trades.length <= 5}><summary>Paper trades ({a.trades.length})</summary>
          <div className="tr-log">{a.trades.slice(0, 25).map((x, i) => (
            <div key={i} className="tr-line"><span className="muted">{new Date(x.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>{' '}
              <span className={`tag mini ${x.side === 'buy' ? 'ok' : 'bad'}`}>{x.side}</span> <b>{fig(+x.qty.toFixed(4))} {x.symbol}</b> at {px(x.price, x.currency)} · {money(x.value)} <span className="muted">· {x.reason}</span></div>
          ))}</div>
        </details>
      )}
    </div>
  )
}
