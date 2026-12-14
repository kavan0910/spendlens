/* Client for /api/markets (same origin): watchlist, candles, signals, forecast and top ranks. */

export interface WatchItem { symbol: string; yahooSymbol: string; name: string; type: string; currency: string; price: number | null; prevClose: number | null; addedAt: number; quotedAt: number | null }
export interface Signal { index: number; time: number; type: 'buy' | 'sell'; price: number }
export interface ScanResult { symbol: string; yahooSymbol: string; currency: string; lastSignal: Signal | null; lastPrice: number; signalCount: number; error?: string }
export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }
export interface CandleSeries { symbol: string; yahooSymbol: string; currency: string; tf: string; candles: Candle[] }
export interface TopRank { ticker: string; name: string; rank: number; price: number; target: number; impliedUpside: number; sector: string; sectorLabel: string; consensus: string; consensusFormatted: string; smartScore: number; onWatchlist?: boolean }
export interface MarketsStatus { mail: { configured: boolean; recipients: number }; scanner: { scanning: boolean; last: { at: string; scanned: number; alerts: number } | null; timeframes: string[]; intervalMin: number }; watchlist: number }
export interface Forecast {
  symbol: string; exchange: string; name: string; currency: string; sourceUrl: string
  price: { current: number; week52High: number | null; week52Low: number | null }
  priceTarget: { low: number | null; average: number | null; median: number | null; high: number | null; estimatesNum: number | null; upsidePct: number | null }
  rating: { mark: number | null; label: string; total: number | null; buy: number | null; hold: number | null; sell: number | null }
  eps: { lastQuarter: number | null; nextQuarterEstimate: number | null; lastYear: number | null; nextYearEstimate: number | null }
  revenue: { lastQuarter: number | null; nextQuarterEstimate: number | null; lastYear: number | null; nextYearEstimate: number | null }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch('/api/markets' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(method !== 'GET' ? { 'x-spendlens': '1' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let j: any = null
  try { j = JSON.parse(await r.text()) } catch { /* not JSON: the API is not running (static hosting) */ }
  if (!r.ok || j === null) throw new Error(j?.error ?? `Markets API unavailable (${r.status})`)
  return j as T
}

export const markets = {
  status: () => call<MarketsStatus>('GET', '/status'),
  watchlist: () => call<{ items: WatchItem[] }>('GET', '/watchlist'),
  add: (symbol: string) => call<{ item: WatchItem; existed?: boolean }>('POST', '/watchlist', { symbol }),
  remove: (symbol: string) => call<{ ok: true }>('DELETE', `/watchlist/${encodeURIComponent(symbol)}`),
  refreshQuotes: () => call<{ items: WatchItem[] }>('POST', '/watchlist/refresh', {}),
  candles: (symbol: string, tf: string) => call<CandleSeries>('GET', `/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}`),
  forecast: (symbol: string) => call<{ forecast: Forecast }>('GET', `/forecast?symbol=${encodeURIComponent(symbol)}`),
  signals: (timeframe: string) => call<{ timeframe: string; scannedAt: string | null; results: ScanResult[]; scanning: boolean }>('GET', `/signals?timeframe=${encodeURIComponent(timeframe)}`),
  scan: (timeframe: string) => call<{ started: boolean }>('POST', '/signals/scan', { timeframe }),
  subscriptions: () => call<{ subscriptions: { symbol: string; timeframe: string }[] }>('GET', '/subscriptions'),
  subscribe: (symbol: string, timeframe: string, enabled: boolean) => call<{ ok: true }>('POST', '/subscriptions', { symbol, timeframe, enabled }),
  recipients: () => call<{ recipients: string[]; custom: boolean }>('GET', '/recipients'),
  setRecipients: (recipients: string[]) => call<{ recipients: string[] }>('POST', '/recipients', { recipients }),
  testEmail: (to: string) => call<{ sentTo: string[] }>('POST', '/email/test', { to }),
  topRanks: () => call<{ fetchedAt: string | null; stocks: TopRank[] }>('GET', '/top-ranks'),
  refreshTopRanks: () => call<{ fetchedAt: string | null; stocks: TopRank[] }>('POST', '/top-ranks/refresh', {}),
}

export const CHART_PRESETS = [
  { id: '5m', range: '1M', bar: '5-min', group: 'Intraday' }, { id: '15m', range: '2M', bar: '15-min', group: 'Intraday' }, { id: '1h', range: '2Y', bar: 'Hourly', group: 'Intraday', extended: true },
  { id: '1y', range: '1Y', bar: 'Daily', group: 'Daily' }, { id: '3y', range: '3Y', bar: 'Daily', group: 'Daily' }, { id: '5y', range: '5Y', bar: 'Daily', group: 'Daily' },
  { id: '3yw', range: '3Y', bar: 'Weekly', group: 'Weekly' }, { id: '5yw', range: '5Y', bar: 'Weekly', group: 'Weekly' }, { id: '10yw', range: '10Y', bar: 'Weekly', group: 'Weekly' },
] as const
export type ChartPreset = (typeof CHART_PRESETS)[number]

export const px = (v: number | null | undefined, ccy = 'USD') => (v == null || !Number.isFinite(v) ? '–' : `${ccy === 'CAD' ? 'C$' : '$'}${v.toFixed(2)}`)
export const big = (v: number | null | undefined, ccy = 'USD') => {
  if (v == null || !Number.isFinite(v)) return '–'
  const p = ccy === 'CAD' ? 'C$' : '$', a = Math.abs(v)
  return a >= 1e12 ? `${p}${(v / 1e12).toFixed(2)}T` : a >= 1e9 ? `${p}${(v / 1e9).toFixed(2)}B` : a >= 1e6 ? `${p}${(v / 1e6).toFixed(2)}M` : a >= 1e3 ? `${p}${(v / 1e3).toFixed(2)}K` : `${p}${v.toFixed(2)}`
}
export const pct = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '–' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}%`)
export const when = (sec: number) => {
  const s = Math.max(0, Date.now() / 1000 - sec)
  return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`
}
export const agoIso = (iso: string | null) => (iso ? when(Date.parse(iso) / 1000) : 'never')
