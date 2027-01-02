import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { combine, emptySettings, sanitizeSettings, type Settings } from '../settings.ts'
import { createBankApi } from '../api.ts'
import { createDemo } from '../demo.ts'
import { createMarket } from '../market.ts'
import { createStore } from '../store.ts'

const trip = (at: number, name = 'US road trip') => ({ id: 'trip-1', kind: 'trip' as const, at, name, home: 'CAD', people: [{ id: 'p1', name: 'Sam' }], createdAt: 1 })
const S = (o: Partial<Settings>): Settings => ({ ...emptySettings(), ...o })
const has = (at: number, name?: string) => S({ splits: { 'trip-1': trip(at, name) } })
const nameOf = (s: Settings) => (s.splits['trip-1'] as ReturnType<typeof trip> | undefined)?.name

describe('split records on the server', () => {
  it('survive a replace from a client that does not know the field', () => {
    const { splits: _s, splitsGone: _g, ...old } = emptySettings()
    expect(nameOf(combine(has(5), sanitizeSettings(old), 'replace'))).toBe('US road trip')
  })
  it('keep the newest edit in both modes', () => {
    for (const mode of ['merge', 'replace'] as const) {
      expect(nameOf(combine(has(9, 'new'), has(5, 'old'), mode))).toBe('new')
      expect(nameOf(combine(has(5, 'old'), has(9, 'new'), mode))).toBe('new')
    }
  })
  it('do not come back from another device once deleted', () => {
    const deleted = S({ splitsGone: { 'trip-1': 10 } })
    for (const mode of ['merge', 'replace'] as const) {
      expect(combine(deleted, has(5), mode).splits).toEqual({})
      expect(combine(has(5), deleted, mode).splits).toEqual({})
    }
  })
  it('drop malformed records', () => {
    const s = sanitizeSettings({ splits: { 'trip-1': trip(1), bad: { id: 'bad', kind: 'expense', at: 1 }, other: trip(1), junk: 4 }, splitsGone: { a: 1, b: 'x' } })
    expect(Object.keys(s.splits)).toEqual(['trip-1'])
    expect(s.splitsGone).toEqual({ a: 1 })
  })
  it('work with settings saved before the feature', () => {
    const { splits: _s, splitsGone: _g, ...saved } = emptySettings()
    for (const mode of ['merge', 'replace'] as const) expect(nameOf(combine(saved as Settings, has(5), mode))).toBe('US road trip')
    expect(combine(saved as Settings, saved as Settings, 'merge').splits).toEqual({})
  })
})

describe('dated exchange rates', () => {
  let server: Server | null = null
  afterEach(() => { server?.close(); server = null })
  it('asks for that day, caches it apart from latest and rejects bad dates', async () => {
    const urls: string[] = []
    const fetchImpl = (async (u: string) => { urls.push(u); return new Response(JSON.stringify({ date: '2026-11-09', rates: { CAD: 1.41 } })) }) as unknown as typeof fetch
    const market = createMarket({ fetchImpl, now: () => Date.parse('2026-12-01T12:00:00Z') })
    const handler = createBankApi({ store: createStore(null), plaid: null, demo: createDemo(), market })
    server = createServer((req, res) => handler(req, res, () => { res.statusCode = 404; res.end() })).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const get = (q: string) => fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/bank/market/fx?from=USD&to=CAD${q}`)
    const v1 = (day: string) => `https://api.frankfurter.dev/v1/${day}?base=USD&symbols=CAD`

    expect((await get('&date=2026-11-09')).status).toBe(200)
    await get('&date=2026-11-09')
    await get('')
    await get('&date=2026-12-01')   // today and later are the latest rate
    await get('&date=2030-01-01')
    expect(urls).toEqual([v1('2026-11-09'), v1('latest')])
    for (const bad of ['2026-02-30', '2026-13-01', '1999-01-03', 'yesterday', '2026-1-5', '']) expect((await get(`&date=${bad}`)).status, bad).toBe(400)
    expect(urls).toHaveLength(2)
  })
})
