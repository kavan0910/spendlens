import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createBankApi } from '../api.ts'
import { createDemo } from '../demo.ts'
import { createMarket, avSymbol, isRelevant, listingCurrency, parseAlphaVantage, parseAvQuote, parseFinnhubQuote, parseRss } from '../market.ts'
import { createPlaid, PlaidError } from '../plaid.ts'
import { createStore } from '../store.ts'
import { addSnapshot, makeSnapshot, normalizeInvest } from '../sync.ts'

let server: Server | null = null
afterEach(() => { server?.close(); server = null })

async function boot(opts: { plaid?: ReturnType<typeof createPlaid> | null; market?: ReturnType<typeof createMarket>; now?: () => number } = {}) {
  const store = createStore(null)
  const handler = createBankApi({ store, plaid: opts.plaid ?? null, demo: createDemo(() => new Date('2026-11-09T12:00:00')), market: opts.market, now: opts.now })
  server = createServer((req, res) => handler(req, res, () => { res.statusCode = 404; res.end() })).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + '/api/bank' + path, { method, headers: { 'content-type': 'application/json', ...(method !== 'GET' ? { 'x-spendlens': '1' } : {}) }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, json: (await r.json()) as any }
  }
  return { call, store }
}

describe('demo investment account', () => {
  it('connects and exposes holdings, securities, transactions, accounts and a first snapshot', async () => {
    const { call } = await boot()
    await call('POST', '/demo', { key: 'invest' })
    const inv = (await call('GET', '/invest')).json
    const it = inv.items[0]
    expect(it).toMatchObject({ name: 'Demo Invest (simulated)', status: 'ok' })
    expect(it.accounts.map((a: any) => a.name)).toEqual(['TFSA', 'RRSP', 'Non-registered'])
    expect(it.holdings).toHaveLength(7)
    expect(Object.keys(it.securities)).toContain('sec-vfv')
    expect(it.txns.length).toBeGreaterThan(25)
    expect(it.snapshots).toHaveLength(1)
    // snapshot = sum of holdings per currency
    const cad = it.holdings.filter((h: any) => h.currency === 'CAD').reduce((a: number, h: any) => a + h.value, 0)
    expect(it.snapshots[0].total.CAD).toBeCloseTo(cad)
    expect(inv.historyAvailable).toBe(false)
  })

  it('only investment connections appear; ordinary banks do not', async () => {
    const { call } = await boot()
    await call('POST', '/demo', { key: 'bank' })
    await call('POST', '/demo', { key: 'invest' })
    expect((await call('GET', '/invest')).json.items.map((i: any) => i.name)).toEqual(['Demo Invest (simulated)'])
    const st = (await call('GET', '/status')).json.items
    expect(st.find((i: any) => i.institution.name.includes('Invest')).investStatus).toBe('ok')
    expect(st.find((i: any) => i.institution.name.includes('Bank')).investStatus).toBeNull()
  })

  it('throttles automatic refreshes but a forced refresh always runs, keeping one snapshot per day', async () => {
    let t = new Date('2026-11-09T12:00:00').getTime()
    const { call } = await boot({ now: () => t })
    await call('POST', '/demo', { key: 'invest' })
    const asOf = () => call('GET', '/invest').then(r => r.json.items[0].asOf)
    const first = await asOf()
    t += 10 * 60e3; await call('POST', '/sync', {})
    expect(await asOf()).toBe(first)                                   // 10 min later: not refreshed
    t += 7 * 3600e3; await call('POST', '/sync', {})
    expect(await asOf()).toBeGreaterThan(first)                        // > 6 h: refreshed
    await call('POST', '/invest/refresh', {})
    expect((await call('GET', '/invest')).json.items[0].snapshots).toHaveLength(1)   // same calendar day: replaced, not duplicated
    t += 24 * 3600e3; await call('POST', '/invest/refresh', {})
    expect((await call('GET', '/invest')).json.items[0].snapshots.map((x: any) => x.date)).toEqual(['2026-11-09', '2026-11-10'])   // next day: added
  })
})

describe('real-style connection that still needs investments consent', () => {
  const acct = (id: string, name: string, type: string, subtype: string, bal: number) => ({ account_id: id, name, type, subtype, mask: id.slice(-4), balances: { current: bal, iso_currency_code: 'CAD' } })
  function plaidMock(state: { consent: boolean }) {
    const calls: { path: string; body: any }[] = []
    const impl = (async (url: string, init: any) => {
      const path = new URL(url).pathname, body = JSON.parse(init.body)
      calls.push({ path, body })
      const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status })
      switch (path) {
        case '/item/public_token/exchange': return json({ access_token: body.public_token === 'p-bank' ? 'tok-bank' : 'tok-ws', item_id: 'i' })
        case '/transactions/sync': return json({ added: [], modified: [], removed: [], next_cursor: 'c', has_more: false, accounts: [acct('cash0599', 'Cash', 'depository', 'checking', 0)] })
        case '/accounts/get':
          return json({ accounts: body.access_token === 'tok-bank' ? [acct('chq1111', 'Chequing', 'depository', 'checking', 10)] : [acct('cash0599', 'Cash', 'depository', 'checking', 0), acct('rrsp4444', 'RRSP', 'investment', 'rrsp', 376.5), acct('tfsa5555', 'TFSA', 'investment', 'tfsa', 25699.5)] })
        case '/investments/holdings/get':
          if (!state.consent) return json({ error_code: 'ADDITIONAL_CONSENT_REQUIRED', error_message: 'no consent' }, 400)
          return json({ accounts: [acct('rrsp4444', 'RRSP', 'investment', 'rrsp', 376.5), acct('tfsa5555', 'TFSA', 'investment', 'tfsa', 25699.5)],
            holdings: [{ account_id: 'tfsa5555', security_id: 's1', quantity: 100, institution_price: 250, institution_value: 25000, cost_basis: 21000, iso_currency_code: 'CAD' }],
            securities: [{ security_id: 's1', name: 'Some ETF', ticker_symbol: 'ZZZ', type: 'etf', market_identifier_code: 'XTSE', iso_currency_code: 'CAD' }] })
        case '/investments/transactions/get':
          return json({ investment_transactions: [{ investment_transaction_id: 'x1', account_id: 'tfsa5555', security_id: 's1', date: '2026-10-01', name: 'Buy', quantity: 10, amount: 2500, price: 250, type: 'buy', subtype: 'buy' }], total_investment_transactions: 1 })
        case '/link/token/create': return json({ link_token: 'link-x' })
        default: return json({}, 404)
      }
    }) as unknown as typeof fetch
    return { impl, calls }
  }
  const cfg = { clientId: 'c', secret: 's', env: 'production' as const, countries: ['CA'] }

  it('shows accounts and balances (and a value history) before consent; never calls investments for an ordinary bank', async () => {
    const state = { consent: false }, m = plaidMock(state)
    const { call } = await boot({ plaid: createPlaid({ ...cfg, fetchImpl: m.impl }) })
    await call('POST', '/exchange', { public_token: 'p-bank', institution: { name: 'EQ Bank' } })
    await call('POST', '/exchange', { public_token: 'p-ws', institution: { name: 'Wealthsimple' } })
    const inv = (await call('GET', '/invest')).json.items
    expect(inv).toHaveLength(1)
    expect(inv[0]).toMatchObject({ name: 'Wealthsimple', status: 'consent_required', holdings: [] })
    expect(inv[0].accounts.map((a: any) => a.name)).toEqual(['RRSP', 'TFSA'])
    expect(inv[0].snapshots[0].total.CAD).toBeCloseTo(376.5 + 25699.5)         // value history starts from balances
    expect(m.calls.filter(c => c.path.startsWith('/investments') && c.body.access_token === 'tok-bank')).toEqual([])
  })

  it('after the user grants consent a forced refresh loads holdings, transactions and security details', async () => {
    const state = { consent: false }, m = plaidMock(state)
    const { call } = await boot({ plaid: createPlaid({ ...cfg, fetchImpl: m.impl }) })
    await call('POST', '/exchange', { public_token: 'p-ws', institution: { name: 'Wealthsimple' } })
    state.consent = true
    const r = (await call('POST', '/invest/refresh', {})).json.items[0]
    expect(r.status).toBe('ok')
    expect(r.holdings[0]).toMatchObject({ securityId: 's1', quantity: 100, value: 25000, costBasis: 21000, currency: 'CAD' })
    expect(r.securities.s1).toMatchObject({ ticker: 'ZZZ', type: 'etf', mic: 'XTSE' })
    expect(r.txns[0]).toMatchObject({ type: 'buy', amount: 2500 })
  })

  it('asks Plaid for investments consent in update mode, and at first connection', async () => {
    const m = plaidMock({ consent: false })
    const p = createPlaid({ ...cfg, fetchImpl: m.impl })
    await p.linkToken('tok-ws', { investments: true })
    expect(m.calls[0].body).toMatchObject({ access_token: 'tok-ws', additional_consented_products: ['investments'] })
    expect(m.calls[0].body.products).toBeUndefined()
    await p.linkToken('tok-ws')
    expect(m.calls[1].body.additional_consented_products).toBeUndefined()
    await p.linkToken()
    expect(m.calls[2].body).toMatchObject({ products: ['transactions'], additional_consented_products: ['investments'] })
  })

  it('a Plaid error code is carried through', () => { expect(new PlaidError('x', 'ADDITIONAL_CONSENT_REQUIRED', 400).code).toBe('ADDITIONAL_CONSENT_REQUIRED') })
})

describe('helpers', () => {
  it('normalizes Plaid investments and falls back to the account currency', () => {
    const accounts = [{ id: 'a', name: 'TFSA', mask: null, type: 'investment', subtype: 'tfsa', balance: 1, currency: 'CAD' }]
    const n = normalizeInvest({ accounts: [], securities: [{ security_id: 's', name: null, ticker_symbol: 'AB', type: 'cash' }], holdings: [{ account_id: 'a', security_id: 's', quantity: 1, institution_price: 5, institution_value: 5 }], transactions: [] }, accounts)
    expect(n.holdings[0]).toMatchObject({ currency: 'CAD', costBasis: null })
    expect(n.securities.s).toMatchObject({ name: 'AB', isCash: true })
  })
  it('a snapshot uses the broker\'s account balance (which includes cash that holdings do not itemise)', () => {
    const acc = [{ id: 'a', name: 'TFSA', mask: null, type: 'investment', subtype: 'tfsa', balance: 26025.75, currency: 'CAD' }, { id: 'b', name: 'RRSP', mask: null, type: 'investment', subtype: 'rrsp', balance: null, currency: 'CAD' }]
    const snap = makeSnapshot('2026-11-09', acc, [{ accountId: 'a', value: 18489.21, currency: 'CAD' }, { accountId: 'b', value: 361.55, currency: 'CAD' }, { accountId: 'zz', value: 10, currency: 'USD' }])
    expect(snap.accounts).toEqual({ a: 26025.75, b: 361.55, zz: 10 })   // a: balance wins; b: no balance -> holdings; zz: unknown account -> holdings
    expect(snap.total).toEqual({ CAD: 26025.75 + 361.55, USD: 10 })
  })
  it('snapshots add up per currency and are replaced within a day', () => {
    const snap = makeSnapshot('2026-11-09', [], [{ accountId: 'a', value: 10, currency: 'CAD' }, { accountId: 'b', value: 5, currency: 'CAD' }, { accountId: 'c', value: 7, currency: 'USD' }])
    expect(snap.total).toEqual({ CAD: 15, USD: 7 })
    const list = addSnapshot(addSnapshot([], snap), { ...snap, total: { CAD: 99 } })
    expect(list).toHaveLength(1)
    expect(list[0].total.CAD).toBe(99)
  })
})

describe('news and price history', () => {
  const rss = `<?xml version="1.0"?><rss><channel>
    <item><title>Why VFV &amp; XEQT win - Yahoo! Finance Canada</title><link>https://example.com/a</link><pubDate>Thu, 15 Oct 2026 12:00:00 GMT</pubDate><source url="https://ca.finance.yahoo.com">Yahoo! Finance Canada</source></item>
    <item><title><![CDATA[Stocks slump on rate fears - Reuters]]></title><link>https://example.com/b</link><pubDate>Fri, 16 Oct 2026 09:30:00 GMT</pubDate><source url="https://reuters.com">Reuters</source></item>
    <item><title>Broken item without link</title><pubDate>Fri, 16 Oct 2026 09:30:00 GMT</pubDate></item>
  </channel></rss>`
  it('parses Google News RSS: decodes entities, strips the publisher suffix, skips broken items', () => {
    const h = parseRss(rss)
    expect(h).toHaveLength(2)
    expect(h[0]).toEqual({ title: 'Why VFV & XEQT win', url: 'https://example.com/a', source: 'Yahoo! Finance Canada', published: '2026-10-15T12:00:00.000Z' })
    expect(h[1].title).toBe('Stocks slump on rate fears')
  })
  it('keeps only English headlines that actually name the holding', () => {
    expect(isRelevant('NBIL stock slides after earnings', 'NBIL', 'GraniteShares 2x Long NBIS Daily ETF')).toBe(true)
    expect(isRelevant('Why $SOXL (SOXL.US) surged today', 'SOXL', 'Direxion Daily Semiconductor Bull 3X Shares')).toBe(true)
    expect(isRelevant('Direxion Daily Semiconductor Bull ETF jumps as chip stocks rally', 'XYZ', 'Direxion Daily Semiconductor Bull 3X Shares')).toBe(true)   // two name words
    expect(isRelevant('Markets wrap: stocks end mixed', 'NBIL', 'GraniteShares 2x Long NBIS Daily ETF')).toBe(false)
    expect(isRelevant('Nejhodnotnější aktiva reálného světa podle tržní kapitalizace', 'RKLX', 'Defiance Daily Target 2X Long RKLB ETF')).toBe(false)
    expect(isRelevant('Best RKLX alternatives 你好 世界 好 的 吧', 'RKLX', 'Defiance Daily Target 2X Long RKLB ETF')).toBe(false)   // mostly non-English
    expect(isRelevant('Apple earnings beat', 'AAPL', 'Apple Inc.')).toBe(true)                                                     // single distinctive name word
    expect(isRelevant('SNXX results', 'NBIL', 'x')).toBe(false)
  })
  it('maps Canadian listings for Alpha Vantage', () => {
    expect(avSymbol('VFV', 'XTSE')).toBe('VFV.TRT')
    expect(avSymbol('AAPL', 'XNAS')).toBe('AAPL')
    expect(avSymbol('ABC', null)).toBe('ABC')
  })
  it('parses Alpha Vantage responses and distinguishes failure reasons', () => {
    const ok = parseAlphaVantage({ 'Meta Data': { '2. Symbol': 'VFV.TRT' }, 'Time Series (Daily)': { '2026-11-02': { '4. close': '140.5' }, '2026-11-01': { '4. close': '139.0' } } })
    expect(ok).toMatchObject({ available: true, symbol: 'VFV.TRT' })
    expect(ok.available && ok.points.map(p => p.date)).toEqual(['2026-11-01', '2026-11-02'])
    expect(parseAlphaVantage({ Note: 'rate limit' })).toEqual({ available: false, reason: 'rate_limited' })
    expect(parseAlphaVantage({ 'Error Message': 'bad' })).toEqual({ available: false, reason: 'unknown_symbol' })
  })
  it('caches successes but retries after a rate limit', async () => {
    let n = 0
    const fetchImpl = (async () => { n++; return new Response(JSON.stringify(n === 1 ? { Note: 'slow down' } : { 'Time Series (Daily)': { '2026-11-02': { '4. close': '1' } } })) }) as unknown as typeof fetch
    const m = createMarket({ fetchImpl, avKey: 'k' })
    expect((await m.history('AAPL')).available).toBe(false)
    expect((await m.history('AAPL')).available).toBe(true)     // not stuck on the earlier failure
    await m.history('AAPL'); expect(n).toBe(2)                 // and now cached
    expect(await createMarket({ fetchImpl }).history('AAPL')).toEqual({ available: false, reason: 'no_key' })
  })
  it('keeps price history on disk, so a restart does not spend the free daily allowance again', async () => {
    const cacheFile = join(mkdtempSync(join(tmpdir(), 'spendlens-mkt-')), 'cache.json')
    let n = 0
    const fetchImpl = (async () => { n++; return new Response(JSON.stringify({ 'Time Series (Daily)': { '2026-11-02': { '4. close': '10' } } })) }) as unknown as typeof fetch
    const first = createMarket({ fetchImpl, avKey: 'k', cacheFile })
    expect((await first.history('AAPL')).available).toBe(true)
    const restarted = createMarket({ fetchImpl, avKey: 'k', cacheFile })       // a new process reading the same file
    expect((await restarted.history('AAPL')).available).toBe(true)
    expect(n).toBe(1)
    // failures are never written down
    const bad = createMarket({ fetchImpl: (async () => new Response(JSON.stringify({ Note: 'slow down' }))) as unknown as typeof fetch, avKey: 'k', cacheFile: join(mkdtempSync(join(tmpdir(), 'spendlens-mkt-')), 'c.json') })
    await bad.history('X'); expect((await bad.history('X')).available).toBe(false)
  })
  it('suggests an exchange rate (cached), and validates input', async () => {
    let n = 0
    const fetchImpl = (async () => { n++; return new Response(JSON.stringify({ base: 'USD', date: '2026-11-09', rates: { CAD: 1.4103 } })) }) as unknown as typeof fetch
    const { call } = await boot({ market: createMarket({ fetchImpl }) })
    expect((await call('GET', '/market/fx?from=usd&to=cad')).json).toEqual({ rate: 1.4103, date: '2026-11-09' })
    await call('GET', '/market/fx?from=USD&to=CAD'); expect(n).toBe(1)
    expect((await call('GET', '/market/fx?from=CAD&to=CAD')).json.rate).toBe(1)
    expect((await call('GET', '/market/fx?from=US&to=CAD')).status).toBe(400)
    const broken = await boot({ market: createMarket({ fetchImpl: (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch }) })
    expect((await broken.call('GET', '/market/fx?from=USD&to=CAD')).status).toBe(502)
  })
  it('serves headlines through the API (identifying itself honestly) and caches them', async () => {
    let n = 0, ua = ''
    const fetchImpl = (async (_u: string, init: any) => { n++; ua = init?.headers?.['user-agent']; return new Response(rss) }) as unknown as typeof fetch
    const { call } = await boot({ market: createMarket({ fetchImpl }) })
    const a = (await call('GET', '/market/news?t=VFV&n=Vanguard%20S%26P%20500')).json
    expect(a.headlines).toHaveLength(1)                      // the generic "Stocks slump" headline does not mention VFV or Vanguard
    await call('GET', '/market/news?t=VFV&n=Vanguard%20S%26P%20500')
    expect(n).toBe(1)
    expect(ua).toContain('SpendLens')
    expect((await call('GET', '/market/news')).status).toBe(400)
    expect((await call('GET', '/market/history?t=VFV')).json).toEqual({ available: false, reason: 'no_key' })
  })
})

describe('live quotes', () => {
  const fh = (c: number, pc = 5, t = 1_762_700_000) => JSON.stringify({ c, d: c - pc, dp: ((c - pc) / pc) * 100, h: c, l: c, o: c, pc, t })
  const av = (price: string, day = '2026-11-06', prev = '5.8600') => JSON.stringify({ 'Global Quote': { '01. symbol': 'X', '05. price': price, '07. latest trading day': day, '08. previous close': prev } })

  it('reads the listing currency from the exchange, not the account currency', () => {
    expect(listingCurrency('XNAS', 'CAD')).toBe('USD')
    expect(listingCurrency('XTSE', 'USD')).toBe('CAD')
    expect(listingCurrency(null, 'CAD')).toBe('CAD')
  })
  it('parses Finnhub (real time) and Alpha Vantage (end of day) quotes', () => {
    const q = parseFinnhubQuote(JSON.parse(fh(6, 5)), 'USD')!
    expect(q).toMatchObject({ price: 6, currency: 'USD', prevClose: 5, source: 'finnhub', live: true })
    expect(q.changePct).toBeCloseTo(20)
    expect(q.asOf).toBe(new Date(1_762_700_000 * 1000).toISOString())
    expect(parseFinnhubQuote({ c: 0, t: 0 }, 'USD')).toBeNull()                     // symbol not covered (e.g. TSX on the free plan)
    const a = parseAvQuote(JSON.parse(av('6.72')), 'USD')
    expect(a.ok && a.quote).toMatchObject({ price: 6.72, source: 'alphavantage', live: false, prevClose: 5.86 })
    expect(parseAvQuote({}, 'USD')).toEqual({ ok: false, reason: 'unsupported' })
    expect(parseAvQuote({ Note: 'x' }, 'USD')).toEqual({ ok: false, reason: 'rate_limited' })
  })
  it('prefers Finnhub for US listings, caches it briefly, and never sends US symbols with a Canadian suffix', async () => {
    const urls: string[] = []
    const fetchImpl = (async (u: string) => { urls.push(u); return new Response(fh(7.5, 7)) }) as unknown as typeof fetch
    const m = createMarket({ fetchImpl, finnhubKey: 'fk', avKey: 'ak' })
    const r = await m.quote('NBIL', 'XNAS', 'CAD')
    expect(r.ok && r.quote).toMatchObject({ source: 'finnhub', currency: 'USD', price: 7.5 })
    await m.quote('NBIL', 'XNAS', 'CAD')
    expect(urls).toHaveLength(1)                                                    // 45 s cache protects the free rate limit
    expect(urls[0]).toContain('finnhub.io/api/v1/quote?symbol=NBIL')
  })
  it('falls back to Alpha Vantage for Canadian listings and when Finnhub does not cover a symbol', async () => {
    const urls: string[] = []
    const fetchImpl = (async (u: string) => { urls.push(u); return new Response(u.includes('finnhub') ? fh(0, 0, 0) : av('24.05', '2026-11-06', '23.9')) }) as unknown as typeof fetch
    const m = createMarket({ fetchImpl, finnhubKey: 'fk', avKey: 'ak', avQuoteBudget: 12 })
    const ca = await m.quote('SVR', 'XTSE', 'CAD')
    expect(ca.ok && ca.quote).toMatchObject({ source: 'alphavantage', currency: 'CAD', live: false })
    expect(urls.every(u => !u.includes('finnhub'))).toBe(true)                      // TSX is not asked of Finnhub
    expect(urls[0]).toContain('symbol=SVR.TRT')
    const us = await m.quote('XYZ', 'XNAS', 'CAD')                                  // Finnhub returned c=0: use Alpha Vantage
    expect(us.ok && us.quote.source).toBe('alphavantage')
  })
  it('by default never spends Alpha Vantage requests on end-of-day quotes (they are reserved for price history)', async () => {
    let n = 0
    const m = createMarket({ avKey: 'ak', fetchImpl: (async () => { n++; return new Response(av('1.0')) }) as unknown as typeof fetch })
    expect((await m.quote('A', 'XNAS', 'USD')).ok).toBe(false)
    expect(n).toBe(0)
  })
  it('reports what is missing: no keys, rate limited, and the daily Alpha Vantage budget', async () => {
    expect(await createMarket({}).quote('A', 'XNAS', 'USD')).toEqual({ ok: false, reason: 'no_key' })
    const limited = createMarket({ finnhubKey: 'fk', fetchImpl: (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch })
    expect(await limited.quote('A', 'XNAS', 'USD')).toEqual({ ok: false, reason: 'rate_limited' })
    let n = 0
    const m = createMarket({ avKey: 'ak', avQuoteBudget: 2, fetchImpl: (async () => { n++; return new Response(av('1.0')) }) as unknown as typeof fetch })
    await m.quote('A', 'XNAS', 'USD'); await m.quote('B', 'XNAS', 'USD')
    expect(await m.quote('C', 'XNAS', 'USD')).toEqual({ ok: false, reason: 'budget' })     // keeps requests for price history
    expect(n).toBe(2)
    await m.quote('A', 'XNAS', 'USD'); expect(n).toBe(2)                                    // cached, costs nothing
  })
  it('the quote budget survives a restart', async () => {
    const cacheFile = join(mkdtempSync(join(tmpdir(), 'spendlens-q-')), 'c.json')
    const fetchImpl = (async () => new Response(av('1.0'))) as unknown as typeof fetch
    const a = createMarket({ avKey: 'ak', avQuoteBudget: 1, fetchImpl, cacheFile })
    await a.quote('A', 'XNAS', 'USD')
    const b = createMarket({ avKey: 'ak', avQuoteBudget: 1, fetchImpl, cacheFile })
    expect(await b.quote('B', 'XNAS', 'USD')).toEqual({ ok: false, reason: 'budget' })
  })
  it('serves quotes through the API and validates symbols', async () => {
    const fetchImpl = (async () => new Response(fh(8, 7))) as unknown as typeof fetch
    const { call } = await boot({ market: createMarket({ fetchImpl, finnhubKey: 'fk' }) })
    const r = (await call('GET', '/market/quotes?items=NBIL:XNAS:CAD,bad%20sym:XNAS:CAD')).json
    expect(r.providers).toEqual({ finnhub: true, alphavantage: false })
    expect(r.quotes.NBIL.quote.price).toBe(8)
    expect(Object.keys(r.quotes)).toEqual(['NBIL'])
  })
})
