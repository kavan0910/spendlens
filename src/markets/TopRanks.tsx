import { useMemo, useState } from 'react'
import { ArrowsClockwise, Plus } from '@phosphor-icons/react'
import { agoIso, markets, pct, px, type TopRank, type WatchItem } from '../lib/markets/api'

type Key = 'ticker' | 'sectorLabel' | 'price' | 'target' | 'impliedUpside' | 'smartScore'

export default function TopRanks({ ranks, fetchedAt, setRanks, watch, setWatch, onOpen }: {
  ranks: TopRank[]; fetchedAt: string | null; setRanks: (r: TopRank[], at: string | null) => void
  watch: WatchItem[]; setWatch: (w: WatchItem[]) => void; onOpen: (symbol: string) => void
}) {
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: 'impliedUpside', dir: -1 })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const held = useMemo(() => new Set(watch.map(w => w.symbol)), [watch])

  const rows = useMemo(() => {
    const q = filter.toLowerCase()
    return ranks.filter(r => `${r.ticker} ${r.name} ${r.sectorLabel}`.toLowerCase().includes(q)).sort((a, b) => {
      const x = a[sort.key], y = b[sort.key]
      return (typeof x === 'string' ? x.localeCompare(String(y)) : (Number(x) || 0) - (Number(y) || 0)) * sort.dir
    }).slice(0, 100)
  }, [ranks, filter, sort])
  const avg = rows.length ? rows.reduce((s, r) => s + r.impliedUpside, 0) / rows.length : 0
  const best = [...rows].sort((a, b) => b.impliedUpside - a.impliedUpside)[0]

  const refresh = async () => { setBusy(true); setErr(''); try { const r = await markets.refreshTopRanks(); setRanks(r.stocks, r.fetchedAt) } catch (e) { setErr((e as Error).message) } finally { setBusy(false) } }
  const add = async (t: string) => { try { const r = await markets.add(t); if (!r.existed) setWatch([r.item, ...watch]) } catch (e) { setErr((e as Error).message) } }
  const th = (key: Key, label: string, right = false) => (
    <th className={right ? 'r' : undefined} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button className="mk-sort" onClick={() => setSort(s => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === 'ticker' || key === 'sectorLabel' ? 1 : -1 }))}>{label}{sort.key === key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</button>
    </th>
  )

  return (
    <div className="card">
      <div className="mk-head">
        <div><h3>Top analyst picks</h3><p className="sub">TipRanks' highest rated stocks. Refreshed daily; updated {agoIso(fetchedAt)}.</p></div>
        <button className="btn" onClick={() => void refresh()} disabled={busy}><ArrowsClockwise size={15} className={busy ? 'spin' : undefined} /> {busy ? 'Refreshing…' : 'Refresh'}</button>
      </div>
      <div className="stats">
        <div className="stat"><span>Names</span><b>{ranks.length}</b></div>
        <div className="stat"><span>Average upside</span><b className={avg >= 0 ? 'up' : 'down'}>{rows.length ? pct(avg) : '–'}</b></div>
        <div className="stat"><span>Best setup</span><b>{best?.ticker ?? '–'}</b><small>{best ? pct(best.impliedUpside) : ''}</small></div>
        <div className="stat"><span>Already watching</span><b>{ranks.filter(r => held.has(r.ticker.toUpperCase())).length}</b></div>
      </div>
      <div className="tools"><input type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Filter ticker, name or sector" aria-label="Filter top ranks" className="mk-filter" /></div>
      {err && <p className="act-err" role="alert">{err}</p>}
      {ranks.length === 0 ? <p className="muted">No ranks loaded yet. Press Refresh.</p> : (
        <div className="tablewrap"><table>
          <thead><tr>{th('ticker', 'Symbol')}{th('sectorLabel', 'Sector')}{th('price', 'Price', true)}{th('target', 'Target', true)}{th('impliedUpside', 'Upside', true)}{th('smartScore', 'Consensus')}<th /></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.ticker}>
              <td><button className="mk-link" onClick={() => onOpen(r.ticker)} title={`Forecast for ${r.ticker}`}><b>{r.ticker}</b></button><span className="acct-tag">{r.name}</span></td>
              <td className="muted">{r.sectorLabel}</td>
              <td className="r num">{px(r.price)}</td>
              <td className="r num muted">{r.target ? px(r.target) : '–'}</td>
              <td className={`r num ${r.impliedUpside >= 0 ? 'up' : 'down'}`}>{r.target ? pct(r.impliedUpside) : '–'}</td>
              <td><span className={`tag ${r.consensusFormatted.includes('SELL') ? 'mk-sell' : r.consensusFormatted.includes('BUY') ? 'mk-buy' : ''}`}>{r.consensusFormatted}</span>{r.smartScore ? <span className="tag" title="TipRanks Smart Score">{r.smartScore}/10</span> : null}</td>
              <td className="r">{held.has(r.ticker.toUpperCase()) ? <span className="muted tiny">Watching</span> : <button className="icon" title={`Add ${r.ticker} to watchlist`} aria-label={`Add ${r.ticker} to watchlist`} onClick={() => void add(r.ticker)}><Plus size={16} /></button>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  )
}
