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
  it('sends the designed email with the receipts you picked, and nothing when one is missing', async () => {
    const sendPersonal = vi.fn(async (_: Parameters<Mail['sendPersonal']>[0]) => {})
    const { url, post } = await start({ configured: () => true, sendPersonal })
    const png = Buffer.from('fake photo'), put = (id: string, mime: string) => fetch(url.replace('split/email', 'bill-image'), { method: 'POST', headers: { 'content-type': 'application/json', 'x-spendlens': '1' }, body: JSON.stringify({ id, mime, data: png.toString('base64') }) })
    await put('split:e1', 'image/jpeg'); await put('split:e2', 'application/pdf')
    const email = { trip: 'Road trip', friend: 'Ana', from: 'Sam', payTo: 'sam@example.com', total: 'CA$5.00', lines: [{ date: 'Jan 1', title: 'Lunch <i>', amount: 'CA$5.00' }] }
    expect((await post({ ...msg, email, receipts: [{ id: 'split:e1', title: 'Lunch: "A/B"' }, { id: 'split:e2', title: 'Hotel' }] })).status).toBe(200)
    const m = sendPersonal.mock.calls[0][0]
    expect(m.html).toContain('Lunch &lt;i&gt;')
    expect(m.html).toContain('src="cid:receipt-1@spendlens"')
    expect(m.attachments).toMatchObject([{ filename: 'Lunch AB.jpg', contentType: 'image/jpeg', cid: 'receipt-1@spendlens' }, { filename: 'Hotel.pdf', contentType: 'application/pdf' }])
    expect(m.attachments![0].content.equals(png)).toBe(true)
    for (const id of ['split:nope', '__proto__', '../store']) expect((await post({ ...msg, email, receipts: [{ id, title: 'x' }] })).status).toBe(404)
    expect(sendPersonal).toHaveBeenCalledTimes(1)
  })
})
