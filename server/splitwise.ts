/* Splitwise API v3 client. A personal API key (secure.splitwise.com/apps) works as a bearer token for your own account. */

const BASE = 'https://secure.splitwise.com/api/v3.0'
const PAGE = 100
const MAX_PAGES = 200   // 20,000 expenses: a safety stop, not a real limit

export interface SwShare { user_id: number; paid_share: string; owed_share: string }
export interface SwExpense {
  id: number; group_id: number | null; description: string; payment: boolean; cost: string; currency_code: string | null
  date: string; updated_at: string; deleted_at: string | null; category?: { name?: string } | null; users: SwShare[]
}
export interface SwMe { id: number; name: string; currency: string | null }

export class SplitwiseError extends Error {
  status: number
  constructor(message: string, status = 502) { super(message); this.status = status }
}

export interface SplitwiseClient {
  me(key: string): Promise<SwMe>
  expenses(key: string, opts?: { updatedAfter?: string | null }): Promise<SwExpense[]>
}

export function createSplitwise(fetchFn: typeof fetch = fetch): SplitwiseClient {
  async function get<T>(key: string, path: string, params: Record<string, string | number> = {}): Promise<T> {
    const url = new URL(BASE + path)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v))
    let r: Response
    try { r = await fetchFn(url, { headers: { authorization: `Bearer ${key}`, accept: 'application/json' } }) }
    catch { throw new SplitwiseError('Could not reach Splitwise. Check your connection.', 502) }
    if (r.status === 401 || r.status === 403) throw new SplitwiseError('Splitwise rejected the API key. Create a new one at secure.splitwise.com/apps.', 401)
    if (r.status === 429) throw new SplitwiseError('Splitwise is rate limiting requests. Try again in a minute.', 429)
    if (!r.ok) throw new SplitwiseError(`Splitwise returned an error (${r.status}).`, 502)
    return (await r.json()) as T
  }
  return {
    async me(key) {
      const j = await get<{ user?: { id: number; first_name?: string; last_name?: string; default_currency?: string } }>(key, '/get_current_user')
      if (!j.user?.id) throw new SplitwiseError('Splitwise did not return your account.', 502)
      return { id: j.user.id, name: [j.user.first_name, j.user.last_name].filter(Boolean).join(' ') || 'Splitwise', currency: j.user.default_currency ?? null }
    },
    async expenses(key, { updatedAfter } = {}) {
      const out: SwExpense[] = []
      for (let page = 0; page < MAX_PAGES; page++) {
        const j = await get<{ expenses?: SwExpense[] }>(key, '/get_expenses', { limit: PAGE, offset: page * PAGE, ...(updatedAfter ? { updated_after: updatedAfter } : {}) })
        const batch = j.expenses ?? []
        out.push(...batch)
        if (batch.length < PAGE) break
      }
      return out
    },
  }
}
