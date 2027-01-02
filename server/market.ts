import { existsSync, readFileSync, writeFileSync } from 'node:fs'

/* News headlines (Google News RSS, a public feed) and optional price history (Alpha Vantage, needs a free key). */

export interface Headline { title: string; url: string; source: string; published: string }
export interface PricePoint { date: string; close: number }
export type HistoryResult = { available: true; symbol: string; points: PricePoint[] } | { available: false; reason: 'no_key' | 'rate_limited' | 'unknown_symbol' | 'error' }

const entities: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' }
const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, m => entities[m] ?? m).trim()

export function parseRss(xml: string, limit = 8): Headline[] {
  const out: Headline[] = []
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const body = m[1]
    const title = decode(body.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '')
    const url = decode(body.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? '')
    const pub = decode(body.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? '')
    const source = decode(body.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] ?? '')
    const t = Date.parse(pub)
    if (!title || !url || isNaN(t)) continue
    // Google appends " - Publisher" to titles
    const clean = source && title.endsWith(` - ${source}`) ? title.slice(0, -(source.length + 3)) : title
    out.push({ title: clean, url, source: source || 'News', published: new Date(t).toISOString() })
    if (out.length >= limit) break
  }
  return out
}

const STOP = new Set(['inc', 'corp', 'corporation', 'co', 'ltd', 'plc', 'etf', 'trust', 'shares', 'share', 'fund', 'daily', 'the', 'group', 'holdings', 'class', 'and', 'for', 'index', 'investments', 'canada', 'global', 'series'])
/**
 * Google News search is loose. Keep a headline only if it is in English and actually names the holding:
 * the ticker as a word, or at least two distinctive words from the fund / company name.
 */
export function isRelevant(title: string, ticker: string, name: string): boolean {
  const ascii = title.replace(/[^\x00-\x7F]/g, '').length / Math.max(1, title.length)
  if (ascii < 0.9) return false
  const t = ` ${title.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `
  const tk = ticker.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (tk.length >= 2 && t.includes(` ${tk} `)) return true
  const toks = [...new Set(name.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w)))]
  return toks.length > 0 && toks.filter(w => t.includes(` ${w} `)).length >= Math.min(2, toks.length)
}

/** Alpha Vantage wants an exchange suffix for Canadian listings. */
export function avSymbol(ticker: string, mic?: string | null) {
  const suffix: Record<string, string> = { XTSE: '.TRT', XTSX: '.TRV', XCNQ: '.CNQ' }
  return ticker + (mic ? suffix[mic] ?? '' : '')
}

export function parseAlphaVantage(j: any): HistoryResult {
  const ts = j?.['Time Series (Daily)']
  if (ts) {
    const points = Object.entries(ts).map(([date, v]: [string, any]) => ({ date, close: parseFloat(v['4. close']) })).filter(p => p.close > 0).sort((a, b) => a.date.localeCompare(b.date))
    return { available: true, symbol: j['Meta Data']?.['2. Symbol'] ?? '', points }
  }
  if (j?.['Error Message']) return { available: false, reason: 'unknown_symbol' }
  if (j?.Note || j?.Information) return { available: false, reason: 'rate_limited' }
  return { available: false, reason: 'error' }
}

export interface FxRate { rate: number; date: string }

export interface Quote { price: number; currency: string; asOf: string; prevClose: number | null; changePct: number | null; source: 'finnhub' | 'alphavantage'; live: boolean }
export type QuoteResult = { ok: true; quote: Quote } | { ok: false; reason: 'no_key' | 'unsupported' | 'rate_limited' | 'budget' | 'error' }

const US_MICS = new Set(['XNAS', 'XNYS', 'ARCX', 'BATS', 'XASE', 'IEXG', 'XNMS', 'XNCM', 'XNGS'])
const CA_MICS = new Set(['XTSE', 'XTSX', 'NEOE', 'XCNQ'])
/** Currency a security is quoted in (its listing), as opposed to the account currency the broker reports it in. */
export const listingCurrency = (mic: string | null | undefined, fallback: string) => (mic && US_MICS.has(mic) ? 'USD' : mic && CA_MICS.has(mic) ? 'CAD' : fallback)

/** Finnhub /quote: c = current, pc = previous close, t = unix time of the last trade. c = 0 means the symbol is not covered. */
export function parseFinnhubQuote(j: any, currency: string): Quote | null {
  if (!j || !(j.c > 0) || !(j.t > 0)) return null
  return { price: j.c, currency, asOf: new Date(j.t * 1000).toISOString(), prevClose: j.pc > 0 ? j.pc : null, changePct: j.pc > 0 ? (j.c / j.pc - 1) * 100 : null, source: 'finnhub', live: true }
}
/** Alpha Vantage GLOBAL_QUOTE on the free plan is end-of-day: it reports the last trading day's close. */
export function parseAvQuote(j: any, currency: string): QuoteResult {
  const q = j?.['Global Quote']
  if (q && q['05. price']) {
    const price = parseFloat(q['05. price']), prev = parseFloat(q['08. previous close'])
    return { ok: true, quote: { price, currency, asOf: `${q['07. latest trading day']}T21:00:00.000Z`, prevClose: prev > 0 ? prev : null, changePct: prev > 0 ? (price / prev - 1) * 100 : null, source: 'alphavantage', live: false } }
  }
  if (j?.Note || j?.Information) return { ok: false, reason: 'rate_limited' }
  return { ok: false, reason: 'unsupported' }
}

export interface MarketDeps { fetchImpl?: typeof fetch; avKey?: string; finnhubKey?: string; now?: () => number; cacheFile?: string; avQuoteBudget?: number; finnhubBase?: string }

export function createMarket({ fetchImpl = fetch, avKey, finnhubKey, now = Date.now, cacheFile, avQuoteBudget = 0, finnhubBase = 'https://finnhub.io' }: MarketDeps = {}) {
  // avQuoteBudget defaults to 0: Alpha Vantage's free quote is only an end-of-day close, which is never newer than the broker's price,
  // while its 25 requests a day are needed for price history. Set it above 0 only if you want end-of-day quotes anyway.
  const cache = new Map<string, { at: number; data: unknown }>()
  // Price history is kept on disk: the free plan allows only 25 requests a day, and a restart must not spend them again.
  if (cacheFile && existsSync(cacheFile)) {
    try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(cacheFile, 'utf8')) as Record<string, { at: number; data: unknown }>)) cache.set(k, v) } catch { /* unreadable cache: start empty */ }
  }
  const persist = () => {
    if (!cacheFile) return
    try { writeFileSync(cacheFile, JSON.stringify(Object.fromEntries([...cache].filter(([k]) => k.startsWith('hist:') || k.startsWith('budget:'))))) } catch { /* best effort */ }
  }
  const cached = async <T>(key: string, ttl: number, load: () => Promise<T>, keep: (d: T) => boolean = () => true): Promise<T> => {
    const hit = cache.get(key)
    if (hit && now() - hit.at < ttl) return hit.data as T
    const data = await load()
    if (keep(data)) { cache.set(key, { at: now(), data }); if (key.startsWith('hist:') || key.startsWith('budget:')) persist() }   // never cache a failure: it might be a passing rate limit
    return data
  }
  return {
    hasHistory: !!avKey,
    quoteProviders: { finnhub: !!finnhubKey, alphavantage: !!avKey },
    /**
     * Current price for one security. Finnhub gives real-time US quotes (free key). Alpha Vantage's free quote is end-of-day and the
     * plan allows 25 requests a day in total, so quotes get a small daily budget and leave the rest for price history.
     */
    async quote(ticker: string, mic: string | null | undefined, currency: string): Promise<QuoteResult> {
      if (!finnhubKey && !avKey) return { ok: false, reason: 'no_key' }
      const ccy = listingCurrency(mic, currency)
      if (finnhubKey && (!mic || US_MICS.has(mic))) {
        const key = `fq:${ticker}`
        const hit = cache.get(key)
        if (hit && now() - hit.at < 45e3) return hit.data as QuoteResult
        try {
          const r = await fetchImpl(`${finnhubBase}/api/v1/quote?symbol=${encodeURIComponent(ticker)}&token=${finnhubKey}`)
          if (r.status === 429) return { ok: false, reason: 'rate_limited' }
          const q = r.ok ? parseFinnhubQuote(await r.json(), ccy) : null
          if (q) { const res: QuoteResult = { ok: true, quote: q }; cache.set(key, { at: now(), data: res }); return res }
        } catch { /* fall through to the other provider */ }
      }
      if (!avKey) return { ok: false, reason: 'unsupported' }
      const symbol = avSymbol(ticker, mic)
      const day = new Date(now()).toISOString().slice(0, 10), bKey = `budget:${day}`
      const used = (cache.get(bKey)?.data as number) ?? 0
      const hit = cache.get(`aq:${symbol}`)
      if (hit && now() - hit.at < 6 * 3600e3) return hit.data as QuoteResult
      if (used >= avQuoteBudget) return { ok: false, reason: avQuoteBudget ? 'budget' : 'unsupported' }
      cache.set(bKey, { at: now(), data: used + 1 }); persist()
      try {
        const r = await fetchImpl(`https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(symbol)}&apikey=${avKey}`)
        const res = parseAvQuote(await r.json(), ccy)
        if (res.ok) cache.set(`aq:${symbol}`, { at: now(), data: res })
        return res
      } catch { return { ok: false, reason: 'error' } }
    },
    news: (ticker: string, name: string) => cached(`news:${ticker}:${name}`, 30 * 60e3, async () => {
      const q = `${name} ${ticker || ''} when:14d`.trim()
      const r = await fetchImpl(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-CA&gl=CA&ceid=CA:en`, { headers: { 'user-agent': 'SpendLens/1.0 (personal finance app)' } })
      if (!r.ok) throw new Error(`News feed unavailable (${r.status})`)
      return parseRss(await r.text(), 40).filter(h => isRelevant(h.title, ticker, name)).slice(0, 8)
    }),
    /** Reference exchange rate from the European Central Bank via the public Frankfurter API. */
    fx: (from: string, to: string, date?: string): Promise<FxRate> => {
      const day = date && date < new Date(now()).toISOString().slice(0, 10) ? date : 'latest'   // today or later has no fixed rate yet
      return cached(day === 'latest' ? `fx:${from}:${to}` : `fx:${from}:${to}:${day}`, 6 * 3600e3, async () => {
        const r = await fetchImpl(`https://api.frankfurter.dev/v1/${day}?base=${from}&symbols=${to}`, { headers: { 'user-agent': 'SpendLens/1.0 (personal finance app)' } })
        if (!r.ok) throw new Error(`Exchange-rate service unavailable (${r.status})`)
        const j: any = await r.json()
        const rate = j?.rates?.[to]
        if (!(rate > 0)) throw new Error(`No rate for ${from} → ${to}`)
        return { rate: +rate, date: String(j.date ?? '') }
      })
    },
    history: (ticker: string, mic?: string | null): Promise<HistoryResult> => {
      if (!avKey) return Promise.resolve({ available: false, reason: 'no_key' })
      const symbol = avSymbol(ticker, mic)
      return cached(`hist:${symbol}`, 12 * 3600e3, async () => {
        try {
          const r = await fetchImpl(`https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(symbol)}&outputsize=compact&apikey=${avKey}`)
          return parseAlphaVantage(await r.json())
        } catch { return { available: false as const, reason: 'error' as const } }
      }, d => d.available || d.reason === 'unknown_symbol')
    },
  }
}
