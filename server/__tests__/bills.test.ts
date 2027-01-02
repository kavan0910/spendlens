import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createBankApi } from '../api.ts'
import { createDemo } from '../demo.ts'
import { combine, emptySettings, sanitizeSettings, type BillRec, type Settings } from '../settings.ts'
import { createStore } from '../store.ts'

const S = (o: Partial<Settings>): Settings => ({ ...emptySettings(), ...o })
const bill = (at: number, name = 'Milk'): BillRec => ({ merchant: 'Shop', date: '2026-12-01', currency: 'CAD', items: [{ name, qty: 1, price: 4.99 }], tax: 0, total: 4.99, at })

describe('bills shared between devices', () => {
  it('a bill attached on one device shows up on another', () => {
    const phone = S({ bills: { t1: bill(100) } })
    expect(combine(phone, emptySettings(), 'merge', 'server').bills).toEqual({ t1: bill(100) })
    expect(combine(null, phone, 'merge').bills).toEqual({ t1: bill(100) })
  })
  it('the newest edit of a bill wins, whichever side it came from', () => {
    const server = S({ bills: { t1: bill(100, 'Milk') } }), laptop = S({ bills: { t1: bill(200, 'Oat milk') } })
    expect(combine(server, laptop, 'merge', 'server').bills.t1.items[0].name).toBe('Oat milk')
  })
  it('a removed bill stays removed, but a bill attached again later comes back', () => {
    const server = S({ billsGone: { t1: 150 } })
    expect(combine(server, S({ bills: { t1: bill(100) } }), 'merge', 'server').bills).toEqual({})
    const again = combine(server, S({ bills: { t1: bill(300) } }), 'merge', 'server')
    expect(again.bills.t1.at).toBe(300)
    expect(again.billsGone.t1).toBeUndefined()
  })
  it('a device or older version saving settings without bills cannot wipe them', () => {
    const server = S({ bills: { t1: bill(100) } })
    expect(combine(server, S({ rules: { A: 'Dining' } }), 'replace').bills).toEqual({ t1: bill(100) })
    expect(combine(server, S({ rules: { A: 'Dining' } }), 'replace').rules).toEqual({ A: 'Dining' })
    expect(combine(server, S({ billsGone: { t1: 200 } }), 'replace').bills).toEqual({})
  })
    it('sanitizes bills: malformed ones are dropped and long text is cut', () => {
    const s = sanitizeSettings({ bills: { ok: { ...bill(1), note: 'x'.repeat(5000), items: [{ name: 'A', qty: 'two', price: 2 }, { qty: 1 }] }, bad: { items: [] }, worse: 'no' }, billsGone: { a: 5, b: 'x' } })
    expect(Object.keys(s.bills)).toEqual(['ok'])
    expect(s.bills.ok.items).toEqual([{ name: 'A', qty: 1, price: 2 }])
    expect(s.bills.ok.note).toHaveLength(2000)
    expect(s.billsGone).toEqual({ a: 5 })
  })
})

let server: Server | null = null
afterEach(() => { server?.close(); server = null })

describe('bill photos through the API', () => {
  it('stores a photo encrypted, serves it to another device, and deletes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sl-bills-'))
    const store = createStore(dir)
    const handler = createBankApi({ store, plaid: null, demo: createDemo(() => new Date('2026-06-15T12:00:00')) })
    server = createServer((req, res) => handler(req, res)).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/bank`
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-spendlens': '1' }, body: body ? JSON.stringify(body) : undefined })
      return { status: r.status, json: (await r.json()) as any }
    }
    const photo = Buffer.from('JPEG-BYTES-of-a-receipt').toString('base64')
    expect((await call('POST', '/bill-image', { id: 'plaid:abc/1', mime: 'image/jpeg', data: photo })).status).toBe(200)
    expect((await call('GET', '/bill-images')).json.ids).toEqual(['plaid:abc/1'])
    const got = await call('GET', '/bill-image?id=' + encodeURIComponent('plaid:abc/1'))
    expect(got.json).toEqual({ mime: 'image/jpeg', data: photo })
    // encrypted at rest, and the id never becomes part of the file path
    const files = readdirSync(join(dir, 'blobs'))
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^[0-9a-f]{64}\.enc$/)
    expect(readFileSync(join(dir, 'blobs', files[0])).includes(Buffer.from('JPEG-BYTES'))).toBe(false)
    expect((await call('POST', '/bill-image', { id: 'x', mime: 'text/html', data: photo })).status).toBe(400)
    expect((await call('DELETE', '/bill-image?id=' + encodeURIComponent('plaid:abc/1'))).status).toBe(200)
    expect((await call('GET', '/bill-image?id=' + encodeURIComponent('plaid:abc/1'))).status).toBe(404)
    expect(readdirSync(join(dir, 'blobs'))).toHaveLength(0)
  })
})
