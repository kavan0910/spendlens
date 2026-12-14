import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createLockApi } from '../lock.ts'

const id = (n: number) => 'A'.repeat(20) + n
describe('Face ID lock setting', () => {
  it('is off until a device registers, then shared by every device', () => {
    const root = mkdtempSync(join(tmpdir(), 'lk-'))
    const api = createLockApi(root)
    expect(api.route('GET', '/', null).body).toMatchObject({ required: false, credentials: [] })
    expect(api.route('POST', '/settings', { required: true }).status).toBe(409)   // nothing can unlock yet
    api.route('POST', '/credential', { id: id(1), rpId: 'phone.ts.net', label: 'iPhone · Safari', enable: true })
    const other = createLockApi(root)   // a second server instance reads the same file
    expect(other.route('GET', '/', null).body).toMatchObject({ required: true, awayMin: 1, credentials: [{ id: id(1), rpId: 'phone.ts.net' }] })
    api.route('POST', '/credential', { id: id(2), rpId: 'phone.ts.net', label: 'iPhone · Home Screen app' })
    expect((api.route('GET', '/', null).body as any).credentials).toHaveLength(2)
  })

  it('validates input, changes auto-lock, and turns off when the last device is removed', () => {
    const api = createLockApi(mkdtempSync(join(tmpdir(), 'lk-')))
    expect(api.route('POST', '/credential', { id: 'bad id!', rpId: 'x' }).status).toBe(400)
    api.route('POST', '/credential', { id: id(1), rpId: 'localhost', enable: true })
    expect(api.route('POST', '/settings', { awayMin: 7 }).status).toBe(400)
    expect(api.route('POST', '/settings', { awayMin: 0 }).body).toMatchObject({ awayMin: 0 })
    api.route('POST', '/used', { id: id(1) })
    expect((api.route('GET', '/', null).body as any).credentials[0].lastUsed).toBeTruthy()
    expect(api.route('POST', '/remove', { id: id(1) }).body).toMatchObject({ required: false, credentials: [] })
  })

  it('refuses cross-origin and header-less writes', async () => {
    const api = createLockApi(mkdtempSync(join(tmpdir(), 'lk-')))
    const res = () => { const o: any = { setHeader() {}, end(b: string) { o.body = b } }; return o }
    const a = res(); await api.handler({ url: '/api/lock/settings', method: 'POST', headers: { host: 'h', origin: 'https://evil.example' } } as any, a); expect(a.statusCode).toBe(403)
    const b = res(); await api.handler({ url: '/api/lock/settings', method: 'POST', headers: { host: 'h' } } as any, b); expect(b.statusCode).toBe(403)
  })
})
