import { useEffect, useMemo, useState } from 'react'
import { ArrowsClockwise, ChartLine, Plus, Target, Trash } from '@phosphor-icons/react'
import { agoIso, markets, pct, px, when, type ScanResult, type WatchItem } from '../lib/markets/api'

type SortKey = 'symbol' | 'price' | 'change' | 'signal'
const QUOTE_STALE_MS = 5 * 60 * 1000

export default function Watchlist({ items, setItems, signals, onOpen }: {
  items: WatchItem[]; setItems: (w: WatchItem[]) => void; signals: ScanResult[]; onOpen: (tab: 'charts' | 'forecast', symbol: string) => void
}) {
  const [symbol, setSymbol] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [err, setErr] = useState('')
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'symbol', dir: 1 })

  const bySym = useMemo(() => new Map(signals.map(s => [s.symbol, s])), [signals])
  const newest = items.reduce((m, w) => Math.max(m, w.quotedAt ?? 0), 0)

  const refresh = async () => {
    setRefreshing(true); setErr('')
    try { setItems((await markets.refreshQuotes()).items) } catch (e) { setErr((e as Error).message) } finally { setRefreshing(false) }
  }
  // prices are stored on the server: refresh them when you open the list and they are more than 5 minutes old
  useEffect(() => { if (items.length && Date.now() - newest > QUOTE_STALE_MS) void refresh() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const add = async () => {
    const s = symbol.trim().toUpperCase()
    if (!s) return
    setBusy(true); setErr('')
    try { const r = await markets.add(s); if (!r.existed) setItems([r.item, ...items]); setSymbol('') } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const remove = async (s: string) => {
    if (!confirm(`Remove ${s} from your watchlist? Its signal alerts stop.`)) return
    try { await markets.remove(s); setItems(items.filter(w => w.symbol !== s)) } catch (e) { setErr((e as Error).message) }
  }

  const change = (w: WatchItem) => (w.price != null && w.prevClose ? ((w.price - w.prevClose) / w.prevClose) * 100 : null)
  const rows = useMemo(() => {
    const q = filter.trim().toUpperCase()
    const val = (w: WatchItem): number | string => sort.key === 'symbol' ? w.symbol : sort.key === 'price' ? w.price ?? -1 : sort.key === 'change' ? change(w) ?? -999 : bySym.get(w.symbol)?.lastSignal?.time ?? 0
    return items.filter(w => !q || w.symbol.includes(q)).sort((a, b) => {
      const x = val(a), y = val(b)
      return (typeof x === 'string' ? x.localeCompare(String(y)) : (x as number) - (y as number)) * sort.dir
    })
  }, [items, filter, sort, bySym]) // eslint-disable-line react-hooks/exhaustive-deps
  const head = (key: SortKey, label: string, right = false) => (
    <th className={right ? 'r' : undefined} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button className="mk-sort" onClick={() => setSort(s => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === 'symbol' ? 1 : -1 }))}>{label}{sort.key === key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</button>
    </th>
  )

  return (
    <div className="card">
      <div className="mk-head">
        <div><h3>Watchlist</h3><p className="sub">{items.length} names. Prices updated {agoIso(newest ? new Date(newest).toISOString() : null)}. Daily buy and sell signals are emailed for every name here.</p></div>
        <button className="btn" onClick={refresh} disabled={refreshing || !items.length}><ArrowsClockwise size={15} className={refreshing ? 'spin' : undefined} /> {refreshing ? 'Updating…' : 'Update prices'}</button>
      </div>
      <form className="tools" onSubmit={e => { e.preventDefault(); void add() }}>
        <input type="text" value={symbol} onChange={e => setSymbol(e.target.value)} placeholder="Add a ticker: AAPL, SHOP.TO, BTC-USD" aria-label="Ticker to add" autoCapitalize="characters" spellCheck={false} />
        <button className="btn primary" type="submit" disabled={busy || !symbol.trim()}><Plus size={15} /> {busy ? 'Adding…' : 'Add'}</button>
        <input type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter watchlist" className="mk-filter" />
      </form>
      {err && <p className="act-err" role="alert">{err}</p>}
      {items.length === 0 ? <p className="muted">Nothing here yet. Add a ticker above.</p> : (
        <div className="tablewrap"><table>
          <thead><tr>{head('symbol', 'Symbol')}{head('price', 'Price', true)}{head('change', 'Day', true)}{head('signal', 'Latest signal')}<th /></tr></thead>
          <tbody>{rows.map(w => {
            const c = change(w), sig = bySym.get(w.symbol)?.lastSignal
            return (
              <tr key={w.symbol}>
                <td><b>{w.symbol}</b>{w.yahooSymbol !== w.symbol && <span className="acct-tag">{w.yahooSymbol}</span>}</td>
                <td className="r num">{px(w.price, w.currency)}</td>
                <td className={`r num ${c == null ? '' : c >= 0 ? 'up' : 'down'}`}>{c == null ? '–' : pct(c, 2)}</td>
                <td>{sig ? <span className={`tag ${sig.type === 'buy' ? 'mk-buy' : 'mk-sell'}`}>{sig.type === 'buy' ? 'Buy' : 'Sell'} · {when(sig.time)}</span> : <span className="muted tiny">None yet</span>}</td>
                <td className="r"><div className="mk-actions">
                  <button className="icon" title={`Chart ${w.symbol}`} aria-label={`Chart ${w.symbol}`} onClick={() => onOpen('charts', w.symbol)}><ChartLine size={16} /></button>
                  <button className="icon" title={`Analyst forecast for ${w.symbol}`} aria-label={`Forecast ${w.symbol}`} onClick={() => onOpen('forecast', w.symbol)}><Target size={16} /></button>
                  <button className="icon" title={`Remove ${w.symbol}`} aria-label={`Remove ${w.symbol}`} onClick={() => void remove(w.symbol)}><Trash size={16} /></button>
                </div></td>
              </tr>
            )
          })}</tbody>
        </table></div>
      )}
    </div>
  )
}
