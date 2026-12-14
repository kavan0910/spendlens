import { afterEach, describe, expect, it, vi } from 'vitest'
import { createScanner } from '../markets/scanner.ts'
import { buildSignalEmail } from '../markets/mailer.ts'
import { createMarketsStore, alertKey } from '../markets/store.ts'
import { activeTimeframes, resolveTimeframe } from '../markets/timeframes.ts'

/** Daily bars ending now: a long decline, then a rally, so EMA13 crosses above EMA21 `ageDays` bars before the last bar (the cross lands 7 bars after the turn). */
function yahooBody(ageDays = 1) {
  const n = 120, now = Math.floor(Date.now() / 1000), day = 86400
  const ts: number[] = [], close: number[] = []
  const turn = n - 1 - ageDays - 7
  for (let i = 0; i < n; i++) { ts.push(now - (n - 1 - i) * day); close.push(i < turn ? 200 - i : 200 - turn + (i - turn) * 4) }
  return { chart: { result: [{ meta: { currency: 'USD' }, timestamp: ts, indicators: { quote: [{ open: close, high: close, low: close, close, volume: close.map(() => 1) }] } }] } }
}
const stubYahoo = (body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })))
const mailer = (sent: boolean, configured = true) => ({ configured: () => configured, recipients: () => ['a@x.com'], verify: async () => {}, sendSignalAlert: vi.fn(async () => sent), sendNotice: vi.fn() })
const env = { SCAN_REQUEST_SPACING_MS: '0', SIGNAL_FRESH_DAYS: '4', SCAN_TIMEFRAME_IDS: '1d' }
const watch = (symbol: string) => ({ symbol, yahooSymbol: symbol, name: '', type: 'Stock', currency: 'USD', price: 1, prevClose: null, addedAt: 0, quotedAt: null })
afterEach(() => vi.unstubAllGlobals())

describe('timeframes', () => {
  it('daily only when 1h emails are disabled', () => {
    const e = { SCAN_TIMEFRAME_IDS: '1d,1h', DISABLE_1H_SIGNAL_EMAILS: 'true' }
    expect(activeTimeframes(e).map(t => t.id)).toEqual(['1d'])
    expect(resolveTimeframe('1h', e)).toBeNull()
    expect(resolveTimeframe('1d', e)?.id).toBe('1d')
  })
  it('scans both by default', () => expect(activeTimeframes({}).map(t => t.id)).toEqual(['1d', '1h']))
})

describe('scanner', () => {
  it('stores the snapshot and emails a fresh crossover exactly once', async () => {
    stubYahoo(yahooBody(1))
    const store = createMarketsStore(null); store.data.watchlist = [watch('AAA')]
    const m = mailer(true)
    const sc = createScanner(store, env, m as never)
    const first = await sc.scanOnce()
    expect(first).toMatchObject({ scanned: 1, alerts: 1 })
    expect(m.sendSignalAlert).toHaveBeenCalledOnce()
    expect(store.data.scans['1d'].results[0].lastSignal?.type).toBe('buy')
    expect(Object.keys(store.data.alerts)).toHaveLength(1)
    expect(await sc.scanOnce()).toMatchObject({ alerts: 0 })           // same bar again: no second email
    expect(m.sendSignalAlert).toHaveBeenCalledOnce()
  })
  it('never emails a crossover older than the freshness window', async () => {
    stubYahoo(yahooBody(30))
    const store = createMarketsStore(null); store.data.watchlist = [watch('OLD')]
    const m = mailer(true)
    await createScanner(store, env, m as never).scanOnce()
    expect(m.sendSignalAlert).not.toHaveBeenCalled()
  })
  it('does not swallow an alert when SMTP fails, so the next pass retries it', async () => {
    stubYahoo(yahooBody(1))
    const store = createMarketsStore(null); store.data.watchlist = [watch('AAA')]
    const m = mailer(false)
    const sc = createScanner(store, env, m as never)
    await sc.scanOnce(); await sc.scanOnce()
    expect(m.sendSignalAlert).toHaveBeenCalledTimes(2)
    expect(Object.keys(store.data.alerts)).toHaveLength(0)
  })
  it('skips already-recorded crossovers (the migrated history)', async () => {
    stubYahoo(yahooBody(1))
    const store = createMarketsStore(null); store.data.watchlist = [watch('AAA')]
    const m = mailer(true)
    const sc = createScanner(store, env, m as never)
    await sc.scanOnce()
    const [key] = Object.keys(store.data.alerts)
    expect(key).toBe(alertKey('AAA', store.data.scans['1d'].results[0].lastSignal!.time, '1d'))
    m.sendSignalAlert.mockClear()
    await sc.scanOnce()
    expect(m.sendSignalAlert).not.toHaveBeenCalled()
  })
  it('keeps the previous snapshot when every symbol fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 500 })))
    const store = createMarketsStore(null); store.data.watchlist = [watch('AAA')]
    store.data.scans['1d'] = { scannedAt: 'before', results: [{ symbol: 'AAA', yahooSymbol: 'AAA', currency: 'USD', lastSignal: null, lastPrice: 5, signalCount: 0 }] }
    await createScanner(store, env, mailer(true) as never).scanOnce()
    expect(store.data.scans['1d'].scannedAt).toBe('before')
  })
})

describe('alert email', () => {
  it('labels timeframe, direction and price', () => {
    const m = buildSignalEmail({ symbol: 'AXON', yahooSymbol: 'AXON', price: 512.3, currency: 'USD', signalTime: 1_700_000_000, signalType: 'sell', timeframe: '1h' })
    expect(m.subject).toContain('[1-Hour]'); expect(m.subject).toContain('Sell AXON @ $512.30')
    expect(m.html).toContain('SpendLens'); expect(m.html).not.toContain('NeoVest')
  })
})
