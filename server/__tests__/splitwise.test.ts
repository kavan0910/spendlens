import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createBankApi } from '../api.ts'
import { createDemo } from '../demo.ts'
import { createSplitwise, SplitwiseError, type SplitwiseClient, type SwExpense } from '../splitwise.ts'
import { toRecord } from '../sync.ts'
import { createStore } from '../store.ts'

let server: Server | null = null
afterEach(() => { server?.close(); server = null })

const ME = 7
const exp = (o: Partial<SwExpense> & { id: number }): SwExpense => ({
  group_id: null, description: 'Dinner', payment: false, cost: '100.0', currency_code: 'CAD', date: '2026-06-10T00:00:00Z',
  updated_at: '2026-06-10T12:00:00Z', deleted_at: null, category: { name: 'Dining out' },
  users: [{ user_id: ME, paid_share: '100.0', owed_share: '50.0' }, { user_id: 9, paid_share: '0.0', owed_share: '50.0' }], ...o,
})

function fake(batches: SwExpense[][]): SplitwiseClient & { calls: (string | null | undefined)[]; keys: string[] } {
  const calls: (string | null | undefined)[] = [], keys: string[] = []
  let i = 0
  return {
    calls, keys,
    async me(key) { keys.push(key); if (key.startsWith('bad')) throw new SplitwiseError('Splitwise rejected the API key.', 401); return { id: ME, name: 'Sam P', currency: 'CAD' } },
    async expenses(_k, o) { calls.push(o?.updatedAfter); return batches[Math.min(i++, batches.length - 1)] },
  }
}

async function boot(sw: SplitwiseClient) {
  const store = createStore(null)
  const handler = createBankApi({ store, plaid: null, demo: createDemo(), splitwise: sw })
  server = createServer((req, res) => handler(req, res, () => { res.statusCode = 404; res.end() })).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + '/api/bank' + path, { method, headers: { 'content-type': 'application/json', ...(method !== 'GET' ? { 'x-spendlens': '1' } : {}) }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, json: (await r.json()) as any }
  }
  return { call, store }
}
const KEY = 'a'.repeat(40)

describe('toRecord', () => {
  it('keeps the account owner side of an expense', () => {
    expect(toRecord(exp({ id: 1 }), ME)).toMatchObject({ id: 1, date: '2026-06-10', cost: 100, paid: 100, owed: 50, payment: false, category: 'Dining out' })
  })
  it('drops deleted expenses and ones the owner is not part of', () => {
    expect(toRecord(exp({ id: 1, deleted_at: '2026-06-11T00:00:00Z' }), ME)).toBeNull()
    expect(toRecord(exp({ id: 2, users: [{ user_id: 9, paid_share: '10', owed_share: '10' }] }), ME)).toBeNull()
    expect(toRecord(exp({ id: 3, users: [{ user_id: ME, paid_share: '0.0', owed_share: '0.0' }] }), ME)).toBeNull()
  })
})

describe('Splitwise through the API', () => {
  it('rejects something that is not an API key without calling Splitwise', async () => {
    const sw = fake([[]])
    const { call } = await boot(sw)
    expect((await call('POST', '/splitwise/connect', { apiKey: 'nope' })).status).toBe(400)
    expect(sw.keys).toHaveLength(0)
  })

  it('reports a rejected key with a clear message and stores nothing', async () => {
    const { call, store } = await boot(fake([[]]))
    const r = await call('POST', '/splitwise/connect', { apiKey: 'bad' + 'x'.repeat(37) })
    expect(r.status).toBe(401)
    expect(r.json.error).toMatch(/rejected/i)
    expect(store.data.splitwise).toBeUndefined()
  })

  it('connects, syncs your side of each expense and never exposes the key', async () => {
    const { call, store } = await boot(fake([[exp({ id: 1 }), exp({ id: 2, users: [{ user_id: 9, paid_share: '40', owed_share: '20' }, { user_id: ME, paid_share: '0', owed_share: '20' }], cost: '40.0' })]]))
    const r = await call('POST', '/splitwise/connect', { apiKey: KEY })
    expect(r.json.splitwise).toMatchObject({ connected: true, name: 'Sam P', status: 'ok', count: 2 })
    expect(JSON.stringify(r.json)).not.toContain(KEY)
    const t = (await call('GET', '/transactions')).json
    expect(JSON.stringify(t)).not.toContain(KEY)
    expect(t.splitwise.records.map((x: any) => [x.id, x.paid, x.owed])).toEqual([[1, 100, 50], [2, 0, 20]])
    expect(store.data.splitwise?.apiKey).toBe(KEY)
  })

  it('later syncs only ask for changes since the last one, and apply edits and deletions', async () => {
    const sw = fake([
      [exp({ id: 1, updated_at: '2026-06-10T12:00:00Z' }), exp({ id: 2, updated_at: '2026-06-11T12:00:00Z' })],
      [exp({ id: 1, cost: '120.0', users: [{ user_id: ME, paid_share: '120', owed_share: '60' }], updated_at: '2026-06-12T12:00:00Z' }), exp({ id: 2, deleted_at: '2026-06-12T13:00:00Z', updated_at: '2026-06-12T13:00:00Z' })],
    ])
    const { call } = await boot(sw)
    await call('POST', '/splitwise/connect', { apiKey: KEY })
    await call('POST', '/splitwise/sync', {})
    expect(sw.calls).toEqual([null, '2026-06-11T12:00:00Z'])
    const recs = (await call('GET', '/transactions')).json.splitwise.records
    expect(recs).toHaveLength(1)
    expect(recs[0]).toMatchObject({ id: 1, cost: 120, owed: 60 })
  })

  it('keeps data and flags the connection when Splitwise starts rejecting the key', async () => {
    const sw: SplitwiseClient = { me: async () => ({ id: ME, name: 'K', currency: null }), expenses: (() => { let n = 0; return async () => { if (n++) throw new SplitwiseError('Splitwise rejected the API key.', 401); return [exp({ id: 1 })] } })() }
    const { call } = await boot(sw)
    await call('POST', '/splitwise/connect', { apiKey: KEY })
    const r = await call('POST', '/splitwise/sync', {})
    expect(r.json.splitwise).toMatchObject({ status: 'unauthorized', count: 1 })
  })

  it('disconnect removes the key and the expenses', async () => {
    const { call, store } = await boot(fake([[exp({ id: 1 })]]))
    await call('POST', '/splitwise/connect', { apiKey: KEY })
    const r = await call('DELETE', '/splitwise')
    expect(r.json.splitwise).toEqual({ connected: false })
    expect(store.data.splitwise).toBeUndefined()
    expect((await call('POST', '/splitwise/sync', {})).status).toBe(404)
  })

  it('refuses writes without the app header', async () => {
    const { call } = await boot(fake([[]]))
    const r = await fetch((server!.address() as AddressInfo) && `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/bank/splitwise`, { method: 'DELETE' })
    expect(r.status).toBe(403)
    void call
  })
})

describe('Splitwise client', () => {
  it('pages through all expenses and sends the key as a bearer token', async () => {
    const seen: string[] = []
    const mk = (n: number) => Array.from({ length: n }, (_, i) => exp({ id: i + 1 }))
    const pages = [mk(100), mk(30)]
    const f = (async (u: URL, init: RequestInit) => {
      seen.push(`${u.searchParams.get('offset')}|${(init.headers as Record<string, string>).authorization}`)
      return new Response(JSON.stringify({ expenses: pages.shift() ?? [] }), { status: 200 })
    }) as unknown as typeof fetch
    const rows = await createSplitwise(f).expenses(KEY)
    expect(rows).toHaveLength(130)
    expect(seen).toEqual([`0|Bearer ${KEY}`, `100|Bearer ${KEY}`])
  })

  it('turns 401 and 429 into readable errors', async () => {
    const mk = (status: number) => createSplitwise((async () => new Response('{}', { status })) as unknown as typeof fetch)
    await expect(mk(401).me(KEY)).rejects.toMatchObject({ status: 401, message: expect.stringMatching(/rejected/i) })
    await expect(mk(429).expenses(KEY)).rejects.toMatchObject({ status: 429 })
  })
})
