import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createBankApi } from '../api.ts'
import { createDemo } from '../demo.ts'
import { createPlaid, fromPlaid } from '../plaid.ts'
import { createStore } from '../store.ts'

let server: Server | null = null
afterEach(() => { server?.close(); server = null })

async function boot(opts: { plaid?: ReturnType<typeof createPlaid> | null } = {}) {
  const store = createStore(null)
  const handler = createBankApi({ store, plaid: opts.plaid ?? null, demo: createDemo(() => new Date('2026-06-15T12:00:00')) })
  server = createServer((req, res) => handler(req, res, () => { res.statusCode = 404; res.end() })).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + '/api/bank' + path, { method, headers: { 'content-type': 'application/json', ...(method !== 'GET' ? { 'x-spendlens': '1' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, json: (await r.json()) as any }
  }
  return { call, store, base }
}

describe('demo bank through the API', () => {
  it('connects two institutions and returns normalized, correctly signed transactions', async () => {
    const { call } = await boot()
    const bank = (await call('POST', '/demo', { key: 'bank' })).json.item
    const card = (await call('POST', '/demo', { key: 'card' })).json.item
    expect(bank.accounts.map((a: any) => a.name)).toEqual(['Chequing', 'Savings'])
    expect(card.accounts[0]).toMatchObject({ type: 'credit', mask: '1007' })
    const { txns, items } = (await call('GET', '/transactions')).json
    expect(items).toHaveLength(2)
    expect(txns.length).toBeGreaterThan(40)
    const pay = txns.find((t: any) => t.description === 'ACME CORP PAYROLL')
    expect(pay.amount).toBeGreaterThan(0)                                          // income is positive in SpendLens
    expect(txns.find((t: any) => t.description === 'E-TRANSFER RENT LANDLORD').amount).toBeLessThan(0)
    expect(new Set(txns.map((t: any) => t.id)).size).toBe(txns.length)             // ids are unique
    expect(txns.every((t: any) => t.id.startsWith('bank:demo:') && /^\d{4}-\d{2}-\d{2}$/.test(t.date))).toBe(true)
  })

  it('later syncs add a pending transaction, then post it without duplicating', async () => {
    const { call } = await boot()
    await call('POST', '/demo', { key: 'card' })
    const count = async () => (await call('GET', '/transactions')).json.txns
    const t0 = await count()
    await call('POST', '/sync')
    const t1 = await count()
    expect(t1.length).toBe(t0.length + 1)
    expect(t1.filter((t: any) => t.pending)).toHaveLength(1)
    await call('POST', '/sync')
    const t2 = await count()
    expect(t2.filter((t: any) => t.pending)).toHaveLength(1)                       // new pending one
    expect(t2.length).toBe(t1.length + 1)                                          // pending removed, posted + new pending added
    expect(t2.some((t: any) => t.id.endsWith('-posted') && !t.pending)).toBe(true)
  })

  it('removes a connection and its transactions', async () => {
    const { call } = await boot()
    const id = (await call('POST', '/demo', { key: 'bank' })).json.item.id
    expect((await call('DELETE', `/items/${id}`)).json.items).toHaveLength(0)
    expect((await call('GET', '/transactions')).json.txns).toHaveLength(0)
  })

  it('refuses requests without the app header or from another origin', async () => {
    const { call, base } = await boot()
    const noHeader = await fetch(base + '/api/bank/sync', { method: 'POST', body: '{}' })
    expect(noHeader.status).toBe(403)
    expect((await call('GET', '/status', undefined, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await call('GET', '/status')).status).toBe(200)
  })

  it('reports plaid as not configured', async () => {
    const { call } = await boot()
    expect((await call('GET', '/status')).json).toMatchObject({ configured: false })
    expect((await call('POST', '/link-token', {})).status).toBe(503)
  })
})

describe('plaid client (mocked HTTP)', () => {
  const rawTxn = (id: string, amount: number, extra: object = {}) => ({ transaction_id: id, account_id: 'a1', amount, date: '2026-06-01', name: 'STARBUCKS', iso_currency_code: 'CAD', pending: false, personal_finance_category: { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_COFFEE' }, ...extra })
  const acct = { account_id: 'a1', name: 'Gold Card', mask: '1007', type: 'credit', subtype: 'credit card', balances: { current: 10, iso_currency_code: 'CAD' } }

  function mockFetch(handlers: Record<string, (body: any, n: number) => { status?: number; json: unknown }>) {
    const calls: { path: string; body: any }[] = []
    const counts: Record<string, number> = {}
    const impl = (async (url: string, init: any) => {
      const path = new URL(url).pathname
      const body = JSON.parse(init.body)
      calls.push({ path, body })
      counts[path] = (counts[path] ?? 0) + 1
      const h = handlers[path]
      if (!h) return new Response('{}', { status: 404 })
      const r = h(body, counts[path])
      return new Response(JSON.stringify(r.json), { status: r.status ?? 200 })
    }) as unknown as typeof fetch
    return { impl, calls }
  }
  const cfg = { clientId: 'cid', secret: 'sec', env: 'sandbox' as const, countries: ['CA', 'US'] }

  it('creates link tokens (new and update mode) with credentials and transaction history', async () => {
    const m = mockFetch({ '/link/token/create': () => ({ json: { link_token: 'link-1' } }) })
    const p = createPlaid({ ...cfg, redirectUri: 'http://localhost:5173/', fetchImpl: m.impl })
    expect(await p.linkToken()).toBe('link-1')
    expect(m.calls[0].body).toMatchObject({ client_id: 'cid', secret: 'sec', products: ['transactions'], country_codes: ['CA', 'US'], redirect_uri: 'http://localhost:5173/', transactions: { days_requested: 730 } })
    await p.linkToken('access-x')
    expect(m.calls[1].body.access_token).toBe('access-x')
    expect(m.calls[1].body.products).toBeUndefined()
  })

  it('pages through /transactions/sync and returns the final cursor', async () => {
    const m = mockFetch({ '/transactions/sync': (_b, n) => n === 1
      ? { json: { added: [rawTxn('t1', 5)], modified: [], removed: [], next_cursor: 'c1', has_more: true, accounts: [acct] } }
      : { json: { added: [rawTxn('t2', 7)], modified: [rawTxn('t1', 6)], removed: [{ transaction_id: 't0' }], next_cursor: 'c2', has_more: false, accounts: [acct] } } })
    const p = createPlaid({ ...cfg, fetchImpl: m.impl })
    const r = await p.syncItem({ id: 'i', accessToken: 'tok', cursor: null })
    expect(r.added.map(t => t.transaction_id)).toEqual(['t1', 't2'])
    expect(r.cursor).toBe('c2')
    expect(m.calls[0].body.cursor).toBeUndefined()
    expect(m.calls[1].body.cursor).toBe('c1')
  })

  it('restarts when data changes while paging', async () => {
    const m = mockFetch({ '/transactions/sync': (_b, n) => n === 1
      ? { status: 400, json: { error_code: 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION', error_message: 'changed' } }
      : { json: { added: [rawTxn('t1', 5)], modified: [], removed: [], next_cursor: 'c1', has_more: false, accounts: [acct] } } })
    const r = await createPlaid({ ...cfg, fetchImpl: m.impl }).syncItem({ id: 'i', accessToken: 'tok', cursor: 'start' })
    expect(r.added).toHaveLength(1)
  })

  it('flips the sign: Plaid positive (money out) becomes SpendLens negative', () => {
    expect(fromPlaid(rawTxn('t1', 12.5))!.amount).toBe(-12.5)
    expect(fromPlaid(rawTxn('t2', -2100, { name: 'PAYROLL' }))!.amount).toBe(2100)
    expect(fromPlaid(rawTxn('t3', 0))).toBeNull()
    expect(fromPlaid(rawTxn('t4', 5, { pending: true }))!.pending).toBe(true)
  })

  it('exchanges a public token, stores the connection and syncs it; tokens never reach the client', async () => {
    const m = mockFetch({
      '/item/public_token/exchange': () => ({ json: { access_token: 'access-secret', item_id: 'item-1' } }),
      '/transactions/sync': () => ({ json: { added: [rawTxn('t1', 4.5), rawTxn('t2', -900, { name: 'PAYROLL', personal_finance_category: { primary: 'INCOME', detailed: 'INCOME_WAGES' } })], modified: [], removed: [], next_cursor: 'c1', has_more: false, accounts: [acct] } }),
    })
    const { call, store } = await boot({ plaid: createPlaid({ ...cfg, fetchImpl: m.impl }) })
    const r = await call('POST', '/exchange', { public_token: 'public-x', institution: { name: 'American Express', institution_id: 'ins_10' } })
    expect(r.json.item).toMatchObject({ institution: { name: 'American Express' }, status: 'ok', count: 2 })
    expect(JSON.stringify(r.json)).not.toContain('access-secret')
    expect(JSON.stringify((await call('GET', '/status')).json)).not.toContain('access-secret')
    expect(Object.values(store.data.items)[0].accessToken).toBe('access-secret')
    const t = (await call('GET', '/transactions')).json.txns
    expect(t.find((x: any) => x.id === 'bank:plaid:t1').amount).toBe(-4.5)
  })

  it('shows a new connection as "pending" until the bank has data, then "ok"', async () => {
    let ready = false
    const m = mockFetch({
      '/item/public_token/exchange': () => ({ json: { access_token: 'a', item_id: 'i' } }),
      '/transactions/sync': () => ({ json: ready
        ? { added: [rawTxn('t1', 4.5)], modified: [], removed: [], next_cursor: 'c2', has_more: false, accounts: [acct] }
        : { added: [], modified: [], removed: [], next_cursor: 'c1', has_more: false, accounts: [] } }),
    })
    const { call } = await boot({ plaid: createPlaid({ ...cfg, fetchImpl: m.impl }) })
    expect((await call('POST', '/exchange', { public_token: 'p', institution: { name: 'X' } })).json.item).toMatchObject({ status: 'pending', count: 0 })
    ready = true
    expect((await call('POST', '/sync')).json.items[0]).toMatchObject({ status: 'ok', count: 1, error: null })
  })

  it('a manual Sync asks Plaid to fetch from the bank now (throttled); automatic syncs do not', async () => {
    let refreshes = 0, fresh = false
    const m = mockFetch({
      '/item/public_token/exchange': () => ({ json: { access_token: 'a', item_id: 'i' } }),
      '/transactions/refresh': () => { refreshes++; fresh = true; return { json: { request_id: 'r' } } },
      '/transactions/sync': () => ({ json: { added: fresh ? [rawTxn('new', 12)] : [rawTxn('old', 5)], modified: [], removed: [], next_cursor: 'c', has_more: false, accounts: [acct] } }),
    })
    const { call } = await boot({ plaid: createPlaid({ ...cfg, fetchImpl: m.impl }) })
    await call('POST', '/exchange', { public_token: 'p', institution: { name: 'EQ Bank' } })
    expect((await call('POST', '/sync')).json.refreshing).toBe(false)
    expect(refreshes).toBe(0)
    const r = (await call('POST', '/sync', { refresh: true })).json
    expect(r.refreshing).toBe(true)
    expect(refreshes).toBe(1)
    expect(r.items[0]).toMatchObject({ count: 2, newest: '2026-06-01' })
    expect((await call('POST', '/sync', { refresh: true })).json.refreshing).toBe(false)   // pressed again straight away: not billed twice
    expect(refreshes).toBe(1)
  })

  it('never sends an instant refresh for American Express (it asks for a one-time code each time)', async () => {
    let refreshes = 0
    const m = mockFetch({
      '/item/public_token/exchange': () => ({ json: { access_token: 'a', item_id: 'i' } }),
      '/transactions/refresh': () => { refreshes++; return { json: {} } },
      '/transactions/sync': () => ({ json: { added: [rawTxn('t1', 5)], modified: [], removed: [], next_cursor: 'c', has_more: false, accounts: [acct] } }),
    })
    const { call } = await boot({ plaid: createPlaid({ ...cfg, fetchImpl: m.impl }) })
    await call('POST', '/exchange', { public_token: 'p', institution: { name: 'American Express (Canada)' } })
    const r = (await call('POST', '/sync', { refresh: true })).json
    expect(r.refreshing).toBe(false)
    expect(refreshes).toBe(0)
    expect(r.items[0]).toMatchObject({ status: 'ok', count: 1 })      // the ordinary sync still runs
  })

  it('when instant refresh is not on the Plaid plan, the sync still works and says why', async () => {
    const m = mockFetch({
      '/item/public_token/exchange': () => ({ json: { access_token: 'a', item_id: 'i' } }),
      '/transactions/refresh': () => ({ status: 400, json: { error_code: 'PRODUCTS_NOT_SUPPORTED', error_message: 'no' } }),
      '/transactions/sync': () => ({ json: { added: [rawTxn('t1', 5)], modified: [], removed: [], next_cursor: 'c', has_more: false, accounts: [acct] } }),
    })
    const { call } = await boot({ plaid: createPlaid({ ...cfg, fetchImpl: m.impl }) })
    await call('POST', '/exchange', { public_token: 'p', institution: { name: 'EQ Bank' } })
    const r = (await call('POST', '/sync', { refresh: true })).json
    expect(r.refreshing).toBe(false)
    expect(r.items[0]).toMatchObject({ status: 'ok', count: 1 })
    expect(r.items[0].refreshNote).toMatch(/not enabled/)
  })

  it('surfaces "not ready" and "login required" as statuses, not crashes', async () => {
    let code = 'PRODUCT_NOT_READY'
    const m = mockFetch({
      '/item/public_token/exchange': () => ({ json: { access_token: 'a', item_id: 'i' } }),
      '/transactions/sync': () => ({ status: 400, json: { error_code: code, error_message: 'nope' } }),
    })
    const { call } = await boot({ plaid: createPlaid({ ...cfg, fetchImpl: m.impl }) })
    expect((await call('POST', '/exchange', { public_token: 'p', institution: { name: 'X' } })).json.item.status).toBe('pending')
    code = 'ITEM_LOGIN_REQUIRED'
    const s = (await call('POST', '/sync')).json.items[0]
    expect(s.status).toBe('login_required')
  })
})

describe('encrypted store', () => {
  it('persists across restarts, encrypts at rest, and rejects tampering', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spendlens-'))
    const s1 = createStore(dir)
    s1.data.items.x = { id: 'x', provider: 'plaid', accessToken: 'access-super-secret', institution: { name: 'Bank', id: null }, accounts: [], cursor: null, txns: {}, createdAt: 1, lastSync: null, status: 'ok', error: null }
    s1.save()
    const raw = readFileSync(join(dir, 'store.enc'))
    expect(raw.includes(Buffer.from('access-super-secret'))).toBe(false)
    expect(raw.includes(Buffer.from('Bank'))).toBe(false)
    expect(createStore(dir).data.items.x.accessToken).toBe('access-super-secret')
    expect(existsSync(join(dir, '.key'))).toBe(true)
    // a second process writing the same file is picked up, not overwritten
    const s2 = createStore(dir)
    s2.data.items.y = { ...s2.data.items.x, id: 'y' }
    s2.save()
    expect(Object.keys(s1.data.items).sort()).toEqual(['x', 'y'])
    raw[raw.length - 1] ^= 1
    writeFileSync(join(dir, 'store.enc'), raw)
    expect(() => createStore(dir)).toThrow(/decrypt/)
  })
})
