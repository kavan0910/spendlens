/* Client for /api/couch (same origin): the Couch Investor agent. Research only. */

export type Verdict = 'BUY' | 'ADD' | 'HOLD' | 'TRIM' | 'SELL' | 'AVOID' | 'WATCH'
export interface Holding { qty: number; avgCost: number | null; currency: string; weightPct: number | null; name: string }
export interface CouchRun {
  id: string; symbol: string; status: 'done' | 'failed'; error: string | null
  verdict: Verdict | null; conviction: 'low' | 'medium' | 'high' | null; headline: string; bullets: string[]
  buyZone: string; whatWouldChange: string; report: string
  question: string; holding: Holding | null; startedAt: string; finishedAt: string; seconds: number; log: string[]
}
export type CouchSummary = Pick<CouchRun, 'id' | 'symbol' | 'status' | 'error' | 'verdict' | 'conviction' | 'headline' | 'startedAt' | 'finishedAt' | 'seconds'>
export interface CouchJob { id: number; symbol: string; startedAt: string; finishedAt: string | null; log: string[]; error: string | null; result: CouchRun | null }
export interface CouchHealth { ready: boolean; agentReady: boolean; cliReady: boolean; agentDir: string; job: CouchJob | null }

/** Tag colour and plain words for each verdict. */
export const VERDICT: Record<Verdict, { cls: string; plain: string }> = {
  BUY: { cls: 'ok', plain: 'Start a position' }, ADD: { cls: 'ok', plain: 'Add to it' }, HOLD: { cls: '', plain: 'Keep as is' },
  WATCH: { cls: 'warn', plain: 'Watch, wait for a better price' }, TRIM: { cls: 'warn', plain: 'Take some profit' },
  SELL: { cls: 'bad', plain: 'Sell' }, AVOID: { cls: 'bad', plain: 'Stay away' },
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch('/api/couch' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(method !== 'GET' ? { 'x-spendlens': '1' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((data as { error?: string }).error || `Request failed (${r.status})`)
  return data as T
}

export const couch = {
  health: () => call<CouchHealth>('GET', '/health'),
  job: () => call<{ job: CouchJob | null }>('GET', '/job'),
  runs: (symbol = '') => call<{ runs: CouchSummary[] }>('GET', `/runs${symbol ? `?symbol=${encodeURIComponent(symbol)}` : ''}`),
  run: (id: string) => call<{ run: CouchRun }>('GET', `/run?id=${encodeURIComponent(id)}`),
  analyze: (symbol: string, question: string, holding: Holding | null) => call<{ job: CouchJob }>('POST', '/analyze', { symbol, question, holding }),
}
