import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createBankApi } from '../api.ts'
import type { AutoSigninResult } from '../auto-signin.ts'
import { createDemo } from '../demo.ts'
import { createReconnector, MAX_TAPS } from '../reconnect.ts'
import { createStore } from '../store.ts'

let server: Server | null = null
afterEach(() => { server?.close(); server = null })
const tick = () => new Promise(r => setTimeout(r, 5))

function setup() {
  const s = { runs: 0, held: false, t: 0, finish: (() => {}) as (r: AutoSigninResult) => void }
  const r = createReconnector({
    itemId: () => 'amex', now: () => s.t,
    signin: () => { s.runs++; return new Promise(res => { s.finish = res }) },
    acquire: () => !s.held && (s.held = true), release: () => { s.held = false },
  })
  return { s, r }
}
const FAILED: AutoSigninResult = { state: 'failed', bank: 'Amex', itemId: 'amex', why: 'No code.' }

describe('Reconnect from the app', () => {
  it('runs once however often it is tapped, then reports the result and frees the lock', async () => {
    const { s, r } = setup()
    expect(r.state()?.state).toBe('idle')
    r.start('amex'); expect(r.start('amex')?.state).toBe('running')
    expect(s.runs).toBe(1)
    s.finish({ state: 'signed-in' }); await tick()
    expect(r.state()?.state).toBe('signed-in')
    expect(s.held).toBe(false)
    s.t += 11 * 60e3
    expect(r.state()?.state).toBe('idle')              // old news does not linger
  })
  it('refuses other connections, and waits for the daily sync', () => {
    const { s, r } = setup()
    expect(r.start('eq')).toBeNull()
    s.held = true
    expect(r.start('amex')?.why).toMatch(/daily sync is running/)
    expect(s.runs).toBe(0)
  })
  it('stops after three real tries a day; a tap that needed no sign-in does not count', async () => {
    const { s, r } = setup()
    r.start('amex'); s.finish({ state: 'not-needed' }); await tick()
    for (let i = 0; i < MAX_TAPS; i++) { r.start('amex'); s.finish(FAILED); await tick(); expect(r.state()?.why).toBe('No code.') }
    expect(r.start('amex')?.why).toMatch(/already tried 3 times/)
    expect(s.runs).toBe(MAX_TAPS + 1)
    s.t += 25 * 3600e3
    expect(r.start('amex')?.state).toBe('running')
  })
  it('is reachable through the API with the app header only', async () => {
    const { s, r } = setup()
    const h = createBankApi({ store: createStore(null), plaid: null, demo: createDemo(), reconnect: r })
    server = createServer((q, a) => h(q, a)).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/bank/reconnect`
    const post = (itemId: string, headers: Record<string, string> = { 'x-spendlens': '1' }) => fetch(url, { method: 'POST', headers, body: JSON.stringify({ itemId }) })
    expect((await post('amex', {})).status).toBe(403)
    expect((await post('eq', { 'x-spendlens': '1' })).status).toBe(404)
    expect(s.runs).toBe(0)
    expect((await (await post('amex', { 'x-spendlens': '1' })).json() as any).autoReconnect.state).toBe('running')
    s.finish({ state: 'signed-in' }); await tick()
    expect((await (await fetch(url)).json() as any).autoReconnect.state).toBe('signed-in')
  })
})
