import { mkdtempSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBankApi, type Mail } from '../api.ts'
import { createDemo } from '../demo.ts'
import { createStore } from '../store.ts'

let server: Server
afterEach(() => server?.close())
const start = async (mail?: Mail) => {
  server = createServer(createBankApi({ store: createStore(mkdtempSync(join(tmpdir(), 'sl-')), 'x'.repeat(32)), plaid: null, demo: createDemo(), mail }))
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/bank/split/email`
  return { url, post: (body: object, headers: Record<string, string> = { 'x-spendlens': '1' }) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }) }
}
const msg = { to: 'ana@example.com', subject: 'Trip\r\nBcc: x@example.com', text: 'You owe CA$5', replyTo: 'sam@example.com', fromName: 'Sam' }

describe('emailing a split request', () => {
  it('sends one message to one person, with replies to you', async () => {
    const sendPersonal = vi.fn(async () => {})
    const { url, post } = await start({ configured: () => true, sendPersonal })
    expect(await (await fetch(url)).json()).toEqual({ configured: true })
    expect((await post(msg)).status).toBe(200)
    expect(sendPersonal).toHaveBeenCalledExactlyOnceWith({ ...msg, subject: 'Trip Bcc: x@example.com' })
  })
  it('refuses lists, bad addresses, empty text and calls from other sites', async () => {
    const sendPersonal = vi.fn(async () => {})
    const { post } = await start({ configured: () => true, sendPersonal })
    for (const bad of [{ to: 'a@x.com, b@x.com' }, { to: ['a@x.com'] }, { to: '' }, { replyTo: 'nope' }, { text: ' ' }]) expect((await post({ ...msg, ...bad })).status).toBe(400)
    expect((await post(msg, {})).status).toBe(403)
    expect(sendPersonal).not.toHaveBeenCalled()
  })
  it('says so when email is not set up, when sending fails, and stops a flood', async () => {
    expect((await (await start()).post(msg)).status).toBe(503)
    server.close()
    let n = 0
    const { post } = await start({ configured: () => true, sendPersonal: async () => { if (!n++) throw new Error('smtp down') } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const codes: number[] = []
    for (let i = 0; i < 31; i++) codes.push((await post(msg)).status)
    expect([codes[0], codes[1], codes[29], codes[30]]).toEqual([502, 200, 200, 429])
  })
})
