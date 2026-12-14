/** Yahoo Finance + public JSON fetch helpers (server side, so no CORS proxies are needed in the browser). */
export const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

const WRAPPERS: ((u: string) => string)[] = [
  u => u,
  u => u.replace('query1.finance.yahoo.com', 'query2.finance.yahoo.com'),
  u => `https://allorigins.hexlet.app/raw?url=${encodeURIComponent(u)}`,
  u => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
]

/** Direct first, then the alternate Yahoo host and public relays (Yahoo and TipRanks sometimes 429 direct server calls). */
export async function fetchJson(url: string, timeoutMs = 9000): Promise<any> {
  let last: unknown
  for (const wrap of WRAPPERS) {
    try {
      const r = await fetch(wrap(url), { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) })
      if (!r.ok) { last = new Error(`HTTP ${r.status}`); continue }
      const parsed = JSON.parse(await r.text())
      if (parsed && Object.prototype.hasOwnProperty.call(parsed, 'contents')) {
        if (parsed.contents == null) throw new Error('proxy returned no contents')
        return typeof parsed.contents === 'string' ? JSON.parse(parsed.contents) : parsed.contents
      }
      return parsed
    } catch (e) { last = e }
  }
  throw last instanceof Error ? last : new Error('all fetch attempts failed')
}

export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }
export interface CandleSeries { symbol: string; yahooSymbol: string; currency: string; candles: Candle[] }

/** OHLC bars for an explicit lookback window (Yahoo's `range` has no "3y" preset). Gaps (null bars) are dropped. */
export async function fetchCandles(yahooSymbol: string, interval: string, days: number, extendedHours = false): Promise<CandleSeries | null> {
  const period2 = Math.floor(Date.now() / 1000)
  const period1 = period2 - days * 86400
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=${interval}&period1=${period1}&period2=${period2}${extendedHours ? '&includePrePost=true' : ''}`
  const json = await fetchJson(url)
  if (json?.chart?.error) throw new Error(json.chart.error.description || json.chart.error.code || 'Yahoo chart error')
  const r = json?.chart?.result?.[0]
  if (!r) return null
  const ts: number[] = r.timestamp || []
  const q = r.indicators?.quote?.[0] || {}
  const candles: Candle[] = []
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i]
    if (o == null || h == null || l == null || c == null) continue
    candles.push({ time: ts[i], open: o, high: h, low: l, close: c, volume: q.volume?.[i] ?? 0 })
  }
  return { symbol: yahooSymbol, yahooSymbol, currency: r.meta?.currency || 'USD', candles }
}

export interface Quote { price: number; prevClose: number | null; currency: string; yahooSymbol: string }
export async function fetchQuote(yahooSymbol: string): Promise<Quote | null> {
  const json = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=1d&range=5d`)
  const m = json?.chart?.result?.[0]?.meta
  if (!m || !Number(m.regularMarketPrice)) return null
  const prev = Number(m.chartPreviousClose ?? m.previousClose)
  return { price: Number(m.regularMarketPrice), prevClose: Number.isFinite(prev) && prev > 0 ? prev : null, currency: m.currency || 'USD', yahooSymbol }
}

/** Plain US tickers are their own Yahoo symbol; .TO / .V / -USD pass through. */
export const toYahooSymbol = (symbol: string) => String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9.\-^=]/g, '')
