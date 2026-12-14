import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createTradingApi } from '../trading.ts'

function fakeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'tr-'))
  mkdirSync(join(root, 'trading', '.venv', 'bin'), { recursive: true })
  writeFileSync(join(root, 'trading', '.venv', 'bin', 'python'), '')
  writeFileSync(join(root, 'trading', 'ta_bridge.py'), '')
  return root
}

/** A child process that prints the given lines, then exits. Records argv, env and stdin. */
function fakeSpawn(lines: string[]) {
  const calls: { args: string[]; env: Record<string, string>; stdin: string }[] = []
  const spawn = vi.fn((_cmd: string, args: string[], opts: { env: Record<string, string> }) => {
    const call = { args, env: opts.env, stdin: '' }
    calls.push(call)
    const child: any = new EventEmitter()
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = vi.fn()
    child.stdin = { end: (s: string) => { call.stdin = s } }
    setTimeout(() => { for (const l of lines) child.stdout.emit('data', Buffer.from(l + '\n')); child.emit('close', 0) }, 1)
    return child
  })
  return { spawn, calls }
}
const noInfo = async () => null
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise(r => setTimeout(r, 5)) }
const result = (rating: string, ticker = 'AAPL') => JSON.stringify({ ticker, date: '2026-11-16', rating, held: false, seconds: 3, summary: { headline: `Rated ${rating}`, bullets: [], next: '', source: 'llm' }, reports: { decision: 'x' } })

describe('trading agents api', () => {
  it('rejects bad tickers and reports missing install or key', async () => {
    const api = createTradingApi({ VITE_GEMINI_API_KEY: 'k' }, fakeRoot(), { spawn: fakeSpawn([]).spawn as any, fetchInfo: noInfo })
    expect((await api.route('POST', '/analyze', { symbol: '../../etc' }, new URLSearchParams())).status).toBe(400)
    const missing = createTradingApi({ VITE_GEMINI_API_KEY: 'k' }, mkdtempSync(join(tmpdir(), 'tr-')), { spawn: fakeSpawn([]).spawn as any, fetchInfo: noInfo })
    expect((await missing.route('POST', '/analyze', { symbol: 'AAPL' }, new URLSearchParams())).status).toBe(503)
    const noKey = createTradingApi({}, fakeRoot(), { spawn: fakeSpawn([]).spawn as any, fetchInfo: noInfo })
    const r: any = await noKey.route('POST', '/analyze', { symbol: 'AAPL' }, new URLSearchParams())
    expect(r.status).toBe(503)
    expect(r.body.error).toMatch(/AI key/)
  })

  it('runs the agents in the background, passes the key by env only, and saves the analysis', async () => {
    const root = fakeRoot()
    const { spawn, calls } = fakeSpawn(['PROGRESS The technical analyst read the price chart', result('Overweight')])
    const api = createTradingApi({ VITE_GEMINI_API_KEY: 'secret-key' }, root, { spawn: spawn as any, fetchInfo: noInfo })
    const r: any = await api.route('POST', '/analyze', { symbol: 'aapl', depth: 9, analysts: ['market', 'bogus'] }, new URLSearchParams())
    expect(r.status).toBe(200)
    expect((await api.route('POST', '/analyze', { symbol: 'MSFT' }, new URLSearchParams())).status).toBe(409)   // one job at a time
    await until(() => !!r.body.job.finishedAt)
    expect(r.body.job.error).toBeNull()
    expect(r.body.job.log).toContain('The technical analyst read the price chart')
    expect(calls[0].args.join(' ')).not.toContain('secret-key')
    expect(calls[0].env.GOOGLE_API_KEY).toBe('secret-key')
    const req = JSON.parse(calls[0].stdin)
    expect(req).toMatchObject({ ticker: 'AAPL', depth: 3, analysts: ['market'], portfolio: null })
    const h: any = await api.route('GET', '/analysis', null, new URLSearchParams('symbol=AAPL'))
    expect(h.body.latest).toMatchObject({ rating: 'Overweight', ticker: 'AAPL', status: 'done' })
    expect(h.body.latest.log).toContain('The technical analyst read the price chart')
    expect(h.body.latest.request).toMatchObject({ analysts: ['market'], depth: 3 })
    expect(h.body.runs).toHaveLength(1)
    expect(readdirSync(join(root, 'server', 'data', 'trading', 'agents', 'runs', 'AAPL'))).toHaveLength(1)
    const health: any = await api.route('GET', '/health', null, new URLSearchParams())
    expect(health.body.latest.AAPL.rating).toBe('Overweight')
  })

  it('keeps every run in full, failed ones too, and reopens any of them', async () => {
    const root = fakeRoot()
    const runs = [[result('Buy')], [JSON.stringify({ error: 'boom' })], [result('Sell')]]
    let i = 0
    const spawn = vi.fn((...args: any[]) => fakeSpawn(runs[i++]).spawn(...(args as [any, any, any])))
    const api: any = createTradingApi({ GEMINI_API_KEY: 'k' }, root, { spawn: spawn as any, fetchInfo: noInfo })
    for (let n = 0; n < 3; n++) { const r = await api.route('POST', '/analyze', { symbol: 'AAPL' }, new URLSearchParams()); await until(() => !!r.body.job.finishedAt); await new Promise(res => setTimeout(res, 5)) }
    const h = await api.route('GET', '/analysis', null, new URLSearchParams('symbol=AAPL'))
    expect(h.body.runs.map((r: any) => r.status)).toEqual(['done', 'failed', 'done'])
    expect(h.body.runs.map((r: any) => r.rating)).toEqual(['Sell', null, 'Buy'])
    expect(h.body.runs[1].error).toBe('boom')
    expect(h.body.latest.rating).toBe('Sell')
    const old = await api.route('GET', '/run', null, new URLSearchParams(`symbol=AAPL&id=${h.body.runs[2].id}`))
    expect(old.body.run).toMatchObject({ rating: 'Buy', reports: { decision: 'x' } })
    expect((await api.route('GET', '/run', null, new URLSearchParams('symbol=AAPL&id=../../x'))).status).toBe(400)
    const all = await api.route('GET', '/runs', null, new URLSearchParams())
    expect(all.body.runs).toHaveLength(3)
  })

  it('moves runs saved by the older format into the full history', async () => {
    const root = fakeRoot()
    mkdirSync(join(root, 'server', 'data', 'trading', 'agents', 'runs'), { recursive: true })
    const old = (r: string, t: string) => ({ ticker: 'AAPL', date: '2026-11-01', rating: r, held: false, seconds: 1, finishedAt: t, summary: { headline: r, bullets: [], next: '', source: 'llm' }, reports: { decision: r } })
    writeFileSync(join(root, 'server', 'data', 'trading', 'agents', 'runs', 'AAPL.json'), JSON.stringify([old('Hold', '2026-11-02T00:00:00.000Z'), old('Buy', '2026-11-01T00:00:00.000Z')]))
    const api: any = createTradingApi({ GEMINI_API_KEY: 'k' }, root, { spawn: fakeSpawn([]).spawn as any, fetchInfo: noInfo })
    const h = await api.route('GET', '/analysis', null, new URLSearchParams('symbol=AAPL'))
    expect(h.body.runs.map((r: any) => r.rating)).toEqual(['Hold', 'Buy'])
    expect((await api.route('GET', '/health', null, new URLSearchParams())).body.latest.AAPL.rating).toBe('Hold')
  })

  it('surfaces agent errors on the job in plain words', async () => {
    const { spawn } = fakeSpawn([JSON.stringify({ error: 'ResourceExhausted: 429 quota' })])
    const api = createTradingApi({ GEMINI_API_KEY: 'k' }, fakeRoot(), { spawn: spawn as any, fetchInfo: noInfo })
    const r: any = await api.route('POST', '/analyze', { symbol: 'X' }, new URLSearchParams())
    await until(() => !!r.body.job.finishedAt)
    expect(r.body.job.error).toMatch(/rate-limiting/)
  })

  it('refuses cross-origin and header-less writes', async () => {
    const api = createTradingApi({}, fakeRoot(), { spawn: fakeSpawn([]).spawn as any, fetchInfo: noInfo })
    const res = () => { const o: any = { headers: {} as Record<string, string>, setHeader(k: string, v: string) { o.headers[k] = v }, end(b: string) { o.body = b } }; return o }
    const a = res()
    await api.handler({ url: '/api/trading/analyze', method: 'POST', headers: { host: 'localhost', origin: 'https://evil.example' } } as any, a)
    expect(a.statusCode).toBe(403)
    const b = res()
    await api.handler({ url: '/api/trading/analyze', method: 'POST', headers: { host: 'localhost' } } as any, b)
    expect(b.statusCode).toBe(403)
  })
})

describe('paper portfolio from real holdings', () => {
  const quotes: Record<string, { price: number; prevClose: number | null; currency: string }> = {
    AAPL: { price: 200, prevClose: 198, currency: 'USD' }, 'XEQT.TO': { price: 30, prevClose: 30, currency: 'CAD' }, 'USDCAD=X': { price: 1.4, prevClose: 1.4, currency: 'CAD' },
  }
  const fetchQuote = vi.fn(async (s: string) => (quotes[s] ? { ...quotes[s], yahooSymbol: s } : null))
  const make = (lines: string[] = []) => {
    const root = fakeRoot()
    const { spawn, calls } = fakeSpawn(lines)
    return { api: createTradingApi({ GEMINI_API_KEY: 'k' }, root, { spawn: spawn as any, fetchQuote: fetchQuote as any, fetchInfo: noInfo }) as any, root, calls }
  }
  const seed = (api: any) => api.route('POST', '/portfolio/seed', { base: 'CAD', cash: 1000, positions: [{ symbol: 'AAPL', qty: 10, avgCost: 150, currency: 'USD' }, { symbol: 'XEQT.TO', qty: 100, avgCost: 25, currency: 'CAD' }] }, new URLSearchParams())
  const analyse = async (api: any) => { const r = await api.route('POST', '/analyze', { symbol: 'AAPL' }, new URLSearchParams()); await until(() => !!r.body.job.finishedAt); return r }

  it('copies holdings with quantity and average cost, valued in the base currency', async () => {
    const { api } = make()
    const r = await seed(api)
    expect(r.status).toBe(200)
    expect(r.body.account.positions.AAPL).toMatchObject({ qty: 10, avgCost: 150, fromHolding: true })
    // 10 * 200 * 1.4 + 100 * 30 + 1000 cash
    expect(r.body.totals.equity).toBeCloseTo(2800 + 3000 + 1000)
    expect(r.body.account.startValue).toBeCloseTo(6800)
    const aapl = r.body.positions.find((p: any) => p.symbol === 'AAPL')
    expect(aapl.pl).toBeCloseTo(10 * 50 * 1.4)
  })

  it('sells part of a holding at the quote minus slippage and refuses to oversell or overspend', async () => {
    const { api } = make()
    await seed(api)
    const s = await api.route('POST', '/portfolio/order', { symbol: 'AAPL', side: 'sell', qty: 4 }, new URLSearchParams())
    expect(s.status).toBe(200)
    expect(s.body.account.positions.AAPL.qty).toBe(6)
    expect(s.body.account.cash).toBeCloseTo(1000 + 4 * 200 * (1 - 0.0005) * 1.4)
    const tooMuch = await api.route('POST', '/portfolio/order', { symbol: 'XEQT.TO', side: 'buy', qty: 10_000 }, new URLSearchParams())
    expect(tooMuch.status).toBe(400)
    expect(tooMuch.body.error).toMatch(/Not enough paper cash/)
    const none = await api.route('POST', '/portfolio/order', { symbol: 'MSFT', side: 'sell', qty: 1 }, new URLSearchParams())
    expect(none.status).toBe(400)
  })

  it('tells the agents only about cash and the analysed position', async () => {
    const { api, calls } = make([result('Hold')])
    await seed(api)
    await analyse(api)
    expect(JSON.parse(calls[0].stdin).portfolio).toEqual({ cash: 1000, currency: 'CAD', positions: [{ ticker: 'AAPL', quantity: 10, average_price: 150 }] })
  })

  it('following a Sell rating sells the whole paper position; Underweight sells half', async () => {
    const { api } = make([result('Underweight')])
    await seed(api)
    await analyse(api)
    const half = await api.route('POST', '/portfolio/follow', { symbol: 'AAPL' }, new URLSearchParams())
    expect(half.status).toBe(200)
    expect(half.body.trade).toMatchObject({ side: 'sell', qty: 5 })
  })

  it('following a Buy rating tops the position up to 10% of the account, once', async () => {
    const { api } = make([result('Buy', 'XEQT.TO')])
    await api.route('POST', '/portfolio/seed', { base: 'CAD', cash: 10_000, positions: [] }, new URLSearchParams())
    const r = await api.route('POST', '/analyze', { symbol: 'XEQT.TO' }, new URLSearchParams()); await until(() => !!r.body.job.finishedAt)
    const f = await api.route('POST', '/portfolio/follow', { symbol: 'XEQT.TO' }, new URLSearchParams())
    expect(f.body.trade.side).toBe('buy')
    expect(f.body.trade.value).toBeCloseTo(1000, -1)   // 10% of 10,000
    const again = await api.route('POST', '/portfolio/follow', { symbol: 'XEQT.TO' }, new URLSearchParams())
    expect(again.body.trade).toBeNull()
    expect(again.body.note).toMatch(/Nothing to do/)
  })

  it('refuses to follow before any analysis, without spawning the agents', async () => {
    const { api, calls } = make()
    await seed(api)
    const r = await api.route('POST', '/portfolio/follow', { symbol: 'AAPL' }, new URLSearchParams())
    expect(r.status).toBe(409)
    expect(calls.length).toBe(0)
  })

  it('researches the stock behind a leveraged fund, sized as equivalent shares, and flips the rating for inverse funds', async () => {
    const q: Record<string, any> = { NBIL: { price: 5, prevClose: 5, currency: 'USD' }, NBIS: { price: 50, prevClose: 50, currency: 'USD' }, TSLQ: { price: 10, prevClose: 10, currency: 'USD' }, TSLA: { price: 400, prevClose: 400, currency: 'USD' }, 'USDCAD=X': { price: 1.4, prevClose: 1.4, currency: 'CAD' } }
    const info = async (s: string) => ({ NBIS: { name: '', type: 'EQUITY' }, TSLA: { name: '', type: 'EQUITY' } } as any)[s] ?? null
    const root = fakeRoot()
    const { spawn, calls } = fakeSpawn([result('Buy', 'NBIS')])
    const api: any = createTradingApi({ GEMINI_API_KEY: 'k' }, root, { spawn: spawn as any, fetchQuote: (async (s: string) => (q[s] ? { ...q[s], yahooSymbol: s } : null)) as any, fetchInfo: info as any })
    await api.route('POST', '/portfolio/seed', { base: 'CAD', cash: 1000, positions: [
      { symbol: 'NBIL', qty: 100, avgCost: 6, currency: 'USD', name: 'GraniteShares ETF Trust - GraniteShares 2x Long NBIS Daily ETF' },
      { symbol: 'TSLQ', qty: 10, avgCost: 10, currency: 'USD', name: 'Tradr 2X Short TSLA Daily ETF' }] }, new URLSearchParams())
    const u = await api.route('GET', '/underlying', null, new URLSearchParams('symbol=NBIL'))
    expect(u.body.underlying).toMatchObject({ underlying: 'NBIS', leverage: 2, direction: 'long' })
    const r = await api.route('POST', '/analyze', { symbol: 'NBIL' }, new URLSearchParams()); await until(() => !!r.body.job.finishedAt)
    const req = JSON.parse(calls[0].stdin)
    expect(req.ticker).toBe('NBIS')
    expect(req.portfolio.positions).toEqual([{ ticker: 'NBIS', quantity: 20 }])   // 100 x $5 x 2 / $50
    const h = await api.route('GET', '/health', null, new URLSearchParams())
    expect(h.body.latest.NBIL).toMatchObject({ rating: 'Buy', ticker: 'NBIS' })

    const { spawn: sp2, calls: c2 } = fakeSpawn([result('Buy', 'TSLA')])
    const api2: any = createTradingApi({ GEMINI_API_KEY: 'k' }, root, { spawn: sp2 as any, fetchQuote: (async (s: string) => (q[s] ? { ...q[s], yahooSymbol: s } : null)) as any, fetchInfo: info as any })
    const r2 = await api2.route('POST', '/analyze', { symbol: 'TSLQ' }, new URLSearchParams()); await until(() => !!r2.body.job.finishedAt)
    expect(JSON.parse(c2[0].stdin).portfolio.positions).toEqual([{ ticker: 'TSLA', quantity: -0.5 }])   // short exposure
    const f = await api2.route('POST', '/portfolio/follow', { symbol: 'TSLQ' }, new URLSearchParams())
    expect(f.body.analysis).toMatchObject({ rating: 'Sell', analysed: 'Buy', ticker: 'TSLA' })   // Buy TSLA = sell the inverse fund
    expect(f.body.trade).toMatchObject({ side: 'sell', qty: 10 })
    const plain = await api2.route('POST', '/analyze', { symbol: 'TSLQ', useUnderlying: false }, new URLSearchParams())
    expect(plain.status).toBe(200)
  })
})

describe('leveraged fund resolver', () => {
  it('reads the stock from the fund name, confirms it is a stock, and knows index funds', async () => {
    const { resolveUnderlying, candidates, ratingForFund } = await import('../leverage.ts')
    const info = async (s: string) => ({ GOOGL: { name: '', type: 'EQUITY' }, AAPL: { name: 'Apple Inc.', type: 'EQUITY' } } as any)[s] ?? null
    expect(await resolveUnderlying('GGLL', 'Direxion Shares ETF Trust - Direxion Daily GOOGL Bull 2X ETF', info)).toMatchObject({ underlying: 'GOOGL', leverage: 2, direction: 'long' })
    expect(await resolveUnderlying('SOXL', '', info)).toMatchObject({ underlying: 'SOXX', leverage: 3, source: 'known' })
    expect(await resolveUnderlying('AAPL', '', info)).toBeNull()
    expect(await resolveUnderlying('SVR.TO', 'BlackRock iShares Silver Bullion ETF (Hedged)', info)).toBeNull()
    expect(candidates('GraniteShares 2x Long NBIS Daily ETF', 'NBIL')[0]).toBe('NBIS')
    expect(ratingForFund('Overweight', 'short')).toBe('Underweight')
    expect(ratingForFund('Overweight', 'long')).toBe('Overweight')
  })
})
