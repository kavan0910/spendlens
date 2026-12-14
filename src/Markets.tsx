import { useCallback, useEffect, useState } from 'react'
import { markets, type MarketsStatus, type ScanResult, type TopRank, type WatchItem } from './lib/markets/api'
import Charts from './markets/Charts'
import ForecastView from './markets/Forecast'
import Signals from './markets/Signals'
import TopRanks from './markets/TopRanks'
import Watchlist from './markets/Watchlist'

type Tab = 'watchlist' | 'charts' | 'signals' | 'forecast' | 'ranks'
const TABS: [Tab, string][] = [['watchlist', 'Watchlist'], ['charts', 'Charts'], ['signals', 'Signals'], ['forecast', 'Forecast'], ['ranks', 'Top picks']]

/** Watchlist, MA Emperor charts, buy/sell signals (with email alerts), analyst forecasts and top analyst picks. */
// deep links: #markets/charts/AAPL, #markets/forecast/NVDA, #markets/signals
const fromHash = () => {
  const [, t, s] = location.hash.slice(1).split('/')
  return { tab: (TABS.some(([id]) => id === t) ? t : 'watchlist') as Tab, symbol: decodeURIComponent(s ?? '').toUpperCase() }
}

export default function Markets() {
  const [start] = useState(fromHash)
  const [tab, setTab] = useState<Tab>(start.tab)
  const [symbol, setSymbol] = useState(start.symbol)
  const [status, setStatus] = useState<MarketsStatus | null>(null)
  const [watch, setWatch] = useState<WatchItem[]>([])
  const [daily, setDaily] = useState<ScanResult[]>([])
  const [ranks, setRanks] = useState<{ stocks: TopRank[]; at: string | null }>({ stocks: [], at: null })
  const [err, setErr] = useState('')

  useEffect(() => {
    markets.status().then(setStatus).catch(e => setErr((e as Error).message))
    markets.watchlist().then(r => setWatch(r.items)).catch(() => {})
    markets.signals('1d').then(r => setDaily(r.results)).catch(() => {})
    markets.topRanks().then(r => setRanks({ stocks: r.stocks, at: r.fetchedAt })).catch(() => {})
  }, [])

  useEffect(() => { history.replaceState(null, '', `#markets/${tab}${symbol && (tab === 'charts' || tab === 'forecast') ? `/${encodeURIComponent(symbol)}` : ''}`) }, [tab, symbol])
  const open = useCallback((t: Tab, s: string) => { setSymbol(s); setTab(t); scrollTo({ top: 0 }) }, [])
  if (err) return <div className="inv-empty"><h2>Markets are not available</h2><p>{err}. Run SpendLens with <code>npm run dev</code> or <code>npm run start</code> so the market API is available.</p></div>

  return (
    <div className="mk">
      <div className="inv-head"><div><div className="eyebrow">Markets</div><h1>Watch, chart and get alerted</h1></div></div>
      <nav className="seg mk-tabs" role="tablist" aria-label="Markets">
        {TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>)}
      </nav>
      {tab === 'watchlist' && <Watchlist items={watch} setItems={setWatch} signals={daily} onOpen={open} />}
      {tab === 'charts' && <Charts symbol={symbol} hourlyAlerts={!!status?.scanner.timeframes.includes('1h')} onSymbol={setSymbol} />}
      {tab === 'signals' && <Signals status={status} onOpen={(s) => open('charts', s)} />}
      {tab === 'forecast' && <ForecastView symbol={symbol} onSymbol={setSymbol} />}
      {tab === 'ranks' && <TopRanks ranks={ranks.stocks} fetchedAt={ranks.at} setRanks={(stocks, at) => setRanks({ stocks, at })} watch={watch} setWatch={setWatch} onOpen={s => open('forecast', s)} />}
      <p className="disclaimer">Signals and analyst estimates are information, not investment advice. Prices come from Yahoo Finance and can be delayed.</p>
    </div>
  )
}
