/* Client for /api/trading (same origin): TradingAgents analyses and the paper account. Research and paper trading only. */

export type Rating = 'Buy' | 'Overweight' | 'Hold' | 'Underweight' | 'Sell' | 'REVIEW'
export interface AgentSummary { headline: string; bullets: string[]; next: string; source: string }
export interface Underlying { fund: string; underlying: string; leverage: number; direction: 'long' | 'short'; fundName: string; source: 'name' | 'known' }
export interface Analysis {
  symbol?: string; via?: Underlying | null
  ticker: string; date: string; rating: Rating; held: boolean; seconds: number; finishedAt: string
  summary: AgentSummary; reports: Record<string, string>; settings?: Record<string, unknown>
  id?: string; status?: 'done' | 'failed'; error?: string | null; startedAt?: string; log?: string[]; request?: RunRequest
}
/** rating is what to do with the symbol itself (flipped for inverse funds); analysed is the agents' call on ticker */
export interface RunRequest { analysts: string[]; depth: number; usePortfolio: boolean; useUnderlying: boolean; portfolio: { cash: number; currency: string; positions: { ticker: string; quantity: number; average_price?: number }[] } | null }
/** One line per saved run; the full run (every report, the steps, the settings) comes from trading.run(). */
export interface RunSummary {
  id: string; symbol: string; ticker: string; via: Underlying | null; date: string; status: 'done' | 'failed'; error: string | null
  rating: Rating | null; actionRating: Rating | null; headline: string; startedAt: string; finishedAt: string; seconds: number; analysts: string[]; depth: number
}
export interface Latest { rating: Rating; analysed: Rating; ticker: string; via: Underlying | null; date: string; finishedAt: string; headline: string }
export interface Job { id: number; symbol: string; kind: 'analyze'; startedAt: string; finishedAt: string | null; log: string[]; error: string | null; result: Analysis | null }
export type FollowRule = Record<Exclude<Rating, 'REVIEW'>, { target?: number; sell?: number; words: string }>
export interface Health { ready: boolean; provider: string | null; keyReady: boolean; job: Job | null; latest: Record<string, Latest>; followRule: FollowRule }
export interface PaperPositionRow { symbol: string; qty: number; avgCost: number; currency: string; name?: string; fromHolding?: boolean; price: number | null; prevClose: number | null; fx: number | null; value: number | null; pl: number | null; plPct: number | null }
export interface PaperTrade { ts: string; symbol: string; side: 'buy' | 'sell'; qty: number; price: number; currency: string; fx: number; value: number; fee: number; reason: string }
export interface PaperAccount { base: string; cash: number; startValue: number; startedAt: string; seededFrom: 'holdings' | 'empty'; positions: Record<string, unknown>; trades: PaperTrade[] }
export interface Portfolio { account: PaperAccount | null; positions?: PaperPositionRow[]; totals?: { cash: number; invested: number; equity: number; day: number; pl: number; plPct: number | null } }
export interface SeedPosition { symbol: string; name: string; qty: number; avgCost: number | null; currency: string }
export const ANALYSTS = [
  { id: 'market', label: 'Technical', hint: 'price chart and indicators' },
  { id: 'social', label: 'Sentiment', hint: 'headlines, StockTwits and Reddit' },
  { id: 'news', label: 'News', hint: 'company and world news' },
  { id: 'fundamentals', label: 'Fundamentals', hint: 'financial statements' },
] as const

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch('/api/trading' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(method !== 'GET' ? { 'x-spendlens': '1' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let j: any = null
  try { j = JSON.parse(await r.text()) } catch { /* not JSON: the API is not running */ }
  if (!r.ok || j === null) throw new Error(j?.error ?? `Trading API unavailable (${r.status})`)
  return j as T
}

const s = (symbol: string) => encodeURIComponent(symbol)
export const trading = {
  health: () => call<Health>('GET', '/health'),
  job: () => call<{ job: Job | null }>('GET', '/job'),
  latest: () => call<{ latest: Record<string, Latest> }>('GET', '/latest'),
  analysis: (symbol: string) => call<{ symbol: string; latest: Analysis | null; runs: RunSummary[] }>('GET', `/analysis?symbol=${s(symbol)}`),
  run: (symbol: string, id: string) => call<{ run: Analysis }>('GET', `/run?symbol=${s(symbol)}&id=${encodeURIComponent(id)}`),
  runs: () => call<{ runs: RunSummary[] }>('GET', '/runs'),
  underlying: (symbol: string) => call<{ symbol: string; underlying: Underlying | null }>('GET', `/underlying?symbol=${s(symbol)}`),
  analyze: (symbol: string, opts: { analysts: string[]; depth: number; usePortfolio: boolean; useUnderlying: boolean }) => call<{ job: Job }>('POST', '/analyze', { symbol, ...opts }),
  portfolio: () => call<Portfolio>('GET', '/portfolio'),
  seed: (base: string, positions: SeedPosition[], cashLines: { amount: number; currency: string }[], cash = 0) => call<Portfolio>('POST', '/portfolio/seed', { base, positions, cashLines, cash }),
  order: (symbol: string, side: 'buy' | 'sell', qty: number) => call<Portfolio & { trade: PaperTrade }>('POST', '/portfolio/order', { symbol, side, qty }),
  follow: (symbol: string) => call<Portfolio & { trade: PaperTrade | null; note: string; analysis: { rating: Rating; analysed: Rating; ticker: string; date: string } }>('POST', '/portfolio/follow', { symbol }),
  reset: () => call<Portfolio>('POST', '/portfolio/reset', {}),
}

/** Tag class and plain meaning for each rating. */
export const RATING: Record<Rating, { cls: string; plain: string }> = {
  Buy: { cls: 'ok', plain: 'Buy' }, Overweight: { cls: 'ok', plain: 'Own more than usual' }, Hold: { cls: '', plain: 'Keep as is' },
  Underweight: { cls: 'bad', plain: 'Own less than usual' }, Sell: { cls: 'bad', plain: 'Sell' }, REVIEW: { cls: 'warn', plain: 'No clear call' },
}
