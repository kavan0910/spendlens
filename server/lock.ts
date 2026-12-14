import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'

/*
 * The Face ID lock setting, kept on the server so every way of opening SpendLens follows it: Safari, the Home Screen
 * app (which has its own storage) and the Mac. It stores whether the lock is on, how soon it locks again, and the
 * IDs of the passkeys each device registered. Passkey IDs are not secrets; the device's Face ID / passcode is the
 * only thing that unlocks. This is a screen lock for a picked-up phone, behind the Tailscale allowlist, not a login.
 */
export interface LockCredential { id: string; rpId: string; label: string; createdAt: string; lastUsed: string | null }
export interface LockState { required: boolean; awayMin: number; credentials: LockCredential[] }
type Out = { status: number; body: unknown }

const AWAY = [0, 1, 5, 15, 60]
const B64URL = /^[A-Za-z0-9_-]{16,1400}$/
const HOST = /^[a-z0-9.-]{1,253}$/i

export function createLockApi(root = process.cwd()) {
  const file = join(root, 'server', 'data', 'lock.json')
  const load = (): LockState => { try { const s = JSON.parse(readFileSync(file, 'utf8')); return { required: !!s.required, awayMin: AWAY.includes(s.awayMin) ? s.awayMin : 1, credentials: Array.isArray(s.credentials) ? s.credentials : [] } } catch { return { required: false, awayMin: 1, credentials: [] } } }
  const save = (s: LockState) => { if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(s, null, 1)) }
  const ok = (body: unknown): Out => ({ status: 200, body })
  const fail = (status: number, error: string): Out => ({ status, body: { error } })

  function route(method: string, path: string, body: any): Out {
    const s = load()
    if (method === 'GET' && path === '/') return ok(s)
    if (method !== 'POST') return fail(404, 'Not found')
    if (path === '/credential') {
      const id = String(body?.id ?? ''), rpId = String(body?.rpId ?? '').toLowerCase()
      if (!B64URL.test(id) || !HOST.test(rpId)) return fail(400, 'Bad passkey')
      if (!s.credentials.some(c => c.id === id)) s.credentials.push({ id, rpId, label: String(body?.label ?? 'This device').slice(0, 60), createdAt: new Date().toISOString(), lastUsed: null })
      if (body?.enable) s.required = true
      save(s); return ok(s)
    }
    if (path === '/used') { const c = s.credentials.find(c => c.id === body?.id); if (c) { c.lastUsed = new Date().toISOString(); save(s) } return ok(s) }
    if (path === '/remove') { s.credentials = s.credentials.filter(c => c.id !== body?.id); if (!s.credentials.length) s.required = false; save(s); return ok(s) }
    if (path === '/settings') {
      if (typeof body?.required === 'boolean') { if (body.required && !s.credentials.length) return fail(409, 'Set up Face ID on a device first'); s.required = body.required }
      if (body?.awayMin !== undefined) { if (!AWAY.includes(Number(body.awayMin))) return fail(400, 'Bad auto-lock time'); s.awayMin = Number(body.awayMin) }
      save(s); return ok(s)
    }
    return fail(404, 'Not found')
  }

  /** Connect-style middleware for /api/lock. Same origin and X-SpendLens rules as the other APIs. */
  async function handler(req: IncomingMessage, res: ServerResponse, next?: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/api/lock')) { next?.(); return }
    const send = (o: Out) => { res.statusCode = o.status; res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(o.body)) }
    const method = req.method ?? 'GET'
    const origin = req.headers.origin
    if (origin) { try { if (new URL(origin).host !== req.headers.host) return send(fail(403, 'Cross-origin requests are not allowed')) } catch { return send(fail(403, 'Bad origin')) } }
    if (method !== 'GET' && req.headers['x-spendlens'] !== '1') return send(fail(403, 'Missing X-SpendLens header'))
    try {
      let body: any = null
      if (method === 'POST') {
        const chunks: Buffer[] = []
        let size = 0
        for await (const c of req) { size += (c as Buffer).length; if (size > 10_000) return send(fail(413, 'Body too large')); chunks.push(c as Buffer) }
        const text = Buffer.concat(chunks).toString('utf8')
        body = text ? JSON.parse(text) : {}
      }
      send(route(method, url.pathname.slice('/api/lock'.length) || '/', body))
    } catch (e) { send(fail(400, (e as Error).message)) }
  }
  return { handler, route }
}
