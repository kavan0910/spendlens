import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { DEMO_INSTITUTIONS } from './demo.ts'
import { PlaidError, type PlaidProvider, type Provider } from './plaid.ts'
import { createSyncer } from './sync.ts'
import { createSplitwise, SplitwiseError, type SplitwiseClient } from './splitwise.ts'
import { createMarket } from './market.ts'
import { combine, sanitizeSettings } from './settings.ts'
import { isEmail } from '../src/lib/split.ts'
import { cleanEmail, emailHtml, type EmailReceipt } from '../src/lib/splitEmail.ts'
import type { Reconnector } from './reconnect.ts'
import type { BankTxn, Item, SplitwiseData, Store } from './store.ts'

const BILL_MAX_B64 = Math.ceil(8 * 1024 * 1024 / 3) * 4

/** Sends a split request to a friend (see markets/mailer.ts). */
export interface Mail { configured: () => boolean; sendPersonal: (m: { to: string; subject: string; text: string; html?: string; attachments?: MailFile[]; replyTo?: string; fromName?: string }) => Promise<void> }
export interface MailFile { filename: string; content: Buffer; contentType: string; cid?: string }
const MAIL_FILES_MAX = 18 * 1024 * 1024   // most mailboxes refuse anything over 25 MB, and encoding adds a third
const MAIL_PER_HOUR = 30

export interface BankApiDeps { store: Store; plaid: PlaidProvider | null; demo: Provider; now?: () => number; market?: ReturnType<typeof createMarket>; splitwise?: SplitwiseClient; reconnect?: Reconnector; mail?: Mail }

export const summary = (i: Item) => ({
  id: i.id, provider: i.provider, institution: i.institution, accounts: i.accounts,
  lastSync: i.lastSync, status: i.status, error: i.error, count: Object.keys(i.txns).length,
  investStatus: i.invest?.status ?? null,
  refreshedAt: i.refreshedAt ?? null, refreshNote: i.refreshNote ?? null,
  newest: Object.values(i.txns).reduce<string | null>((m, t) => (!m || t.date > m ? t.date : m), null),
  pendingCount: Object.values(i.txns).filter(t => t.pending).length,
})
/** What the browser may see about a Splitwise connection. The API key never leaves the server. */
export const swSummary = (s: SplitwiseData | undefined) => s
  ? { connected: true, name: s.name, currency: s.currency, lastSync: s.lastSync, status: s.status, error: s.error, count: Object.keys(s.records).length }
  : { connected: false as const }

export function createBankApi({ store, plaid, demo, now = Date.now, market = createMarket(), splitwise = createSplitwise(), reconnect, mail }: BankApiDeps) {
  const { providerOf, syncOne, syncInvest, syncSplitwise, refreshOne } = createSyncer({ store, plaid, demo, now, splitwise })
  let mailed: number[] = []   // when recent split requests went out: a stuck button must not flood a friend
  const investPayload = () => ({
    historyAvailable: market.hasHistory,
    items: Object.values(store.data.items).filter(i => i.invest).map(i => ({ id: i.id, name: i.institution.name, provider: i.provider, ...i.invest! })),
  })

  const newItem = (p: Pick<Item, 'provider' | 'institution'> & Partial<Item>): Item => ({
    id: randomUUID(), accounts: [], cursor: null, txns: {}, createdAt: now(), lastSync: null, status: 'new', error: null, ...p,
  })

  type Out = { status: number; body: unknown }
  const ok = (body: unknown): Out => ({ status: 200, body })
  const fail = (status: number, error: string, extra: object = {}): Out => ({ status, body: { error, ...extra } })

  async function route(method: string, path: string, body: any, query: URLSearchParams): Promise<Out> {
    const items = Object.values(store.data.items)
    if (method === 'GET' && path === '/status') {
      return ok({ configured: !!plaid, env: plaid?.env ?? null, demo: Object.keys(DEMO_INSTITUTIONS), items: items.map(summary), splitwise: swSummary(store.data.splitwise), autoReconnect: reconnect?.state() ?? null })
    }
    // sign in on the Mac itself (see auto-signin.ts); the app polls the GET until it is done
    if (method === 'GET' && path === '/reconnect') return ok({ autoReconnect: reconnect?.state() ?? null })
    if (method === 'POST' && path === '/reconnect') {
      const s = reconnect?.start(String(body?.itemId ?? ''))
      return s ? ok({ autoReconnect: s }) : fail(404, 'This connection cannot sign in by itself')
    }
    if (method === 'POST' && path === '/link-token') {
      if (!plaid) return fail(503, 'not_configured')
      const item = body?.itemId ? store.data.items[body.itemId] : null
      if (body?.itemId && !item) return fail(404, 'Unknown connection')
      return ok({ link_token: await plaid.linkToken(item?.accessToken, { investments: !!body?.investments }) })
    }
    if (method === 'POST' && path === '/exchange') {
      if (!plaid) return fail(503, 'not_configured')
      if (!body?.public_token) return fail(400, 'public_token is required')
      const { accessToken, itemId } = await plaid.exchange(String(body.public_token))
      let item = items.find(i => i.provider === 'plaid' && i.accessToken === accessToken)
      if (!item) {
        item = newItem({ provider: 'plaid', accessToken, institution: { name: String(body.institution?.name ?? 'Bank'), id: body.institution?.institution_id ?? itemId } })
        store.data.items[item.id] = item
      }
      await syncOne(item)
      await syncInvest(item, true)
      return ok({ item: summary(item) })
    }
    if (method === 'POST' && path === '/demo') {
      const key = String(body?.key ?? '')
      if (!DEMO_INSTITUTIONS[key]) return fail(400, 'Unknown demo institution')
      const item = newItem({ provider: 'demo', institution: { name: DEMO_INSTITUTIONS[key], id: `demo-${key}` }, demo: { key, calls: 0 } })
      store.data.items[item.id] = item
      await syncOne(item)
      await syncInvest(item, true)
      return ok({ item: summary(item) })
    }
    if (method === 'POST' && path === '/sync') {
      const targets = body?.itemId ? items.filter(i => i.id === body.itemId) : items
      // a manual Sync also asks the banks to fetch now; the new rows land a little later, so the app checks back a few times
      const refreshing = body?.refresh ? (await Promise.all(targets.map(refreshOne))).some(Boolean) : false
      await Promise.all([...targets.map(async i => { await syncOne(i); await syncInvest(i) }), body?.itemId ? null : syncSplitwise()])
      return ok({ refreshing, items: Object.values(store.data.items).map(summary), splitwise: swSummary(store.data.splitwise) })
    }
    // bill photos: kept encrypted on this computer so every device can show them
    if (method === 'GET' && path === '/bill-images') return ok({ ids: Object.keys(store.data.billImages ?? {}) })
    if (path === '/bill-image') {
      const id = method === 'POST' ? String(body?.id ?? '') : query.get('id') ?? ''
      if (!id || id.length > 300) return fail(400, 'id is required')
      const blobName = `bill:${id}`
      if (method === 'GET') {
        const meta = store.data.billImages?.[id], buf = meta ? store.blobs.get(blobName) : null
        return buf ? ok({ mime: meta!.mime, data: buf.toString('base64') }) : fail(404, 'No photo for this bill')
      }
      if (method === 'POST') {
        const mime = String(body?.mime ?? '')
        if (!/^(image\/[\w.+-]{1,40}|application\/pdf)$/.test(mime)) return fail(400, 'Only images and PDFs')
        const data = typeof body?.data === 'string' ? body.data : ''
        if (!data || data.length > BILL_MAX_B64) return fail(413, 'That file is too big (8 MB at most)')
        const buf = Buffer.from(data, 'base64')
        store.blobs.put(blobName, buf)
        store.data.billImages = { ...(store.data.billImages ?? {}), [id]: { mime, size: buf.length, at: now() } }
        store.save()
        return ok({ ok: true })
      }
      if (method === 'DELETE') {
        store.blobs.del(blobName)
        if (store.data.billImages?.[id]) { delete store.data.billImages[id]; store.save() }
        return ok({ ok: true })
      }
    }
    if (method === 'GET' && path === '/settings') return ok({ settings: store.data.settings?.data ?? null, updatedAt: store.data.settings?.updatedAt ?? 0 })
    if (method === 'POST' && path === '/settings') {
      const incoming = sanitizeSettings(body?.settings)
      const merged = combine(store.data.settings?.data ?? null, incoming, body?.mode === 'replace' ? 'replace' : 'merge', body?.prefer === 'incoming' ? 'incoming' : 'server')
      store.data.settings = { updatedAt: now(), data: merged }
      store.save()
      return ok({ settings: merged, updatedAt: store.data.settings.updatedAt })
    }
    // ask a friend to pay you back: one recipient, only when you press Send
    if (method === 'GET' && path === '/split/email') return ok({ configured: !!mail?.configured() })
    if (method === 'POST' && path === '/split/email') {
      if (!mail?.configured()) return fail(503, 'Email is not set up in SpendLens')
      const line = (x: unknown, max: number) => (typeof x === 'string' ? x.replace(/[\r\n]+/g, ' ').trim().slice(0, max) : '')
      const to = body?.to, replyTo = body?.replyTo, subject = line(body?.subject, 200), text = typeof body?.text === 'string' ? body.text.trim() : ''
      if (!isEmail(to) || (replyTo && !isEmail(replyTo))) return fail(400, 'That email address does not look right')
      if (!subject || !text || text.length > 50_000) return fail(400, 'The message is empty or too long')
      // receipts are named by their bill id, so only photos you stored can ever be attached
      const model = cleanEmail(body?.email), files: MailFile[] = [], shown: EmailReceipt[] = []
      for (const [n, r] of (Array.isArray(body?.receipts) ? body.receipts.slice(0, 30) : []).entries()) {
        const id = String(r?.id ?? ''), meta = Object.hasOwn(store.data.billImages ?? {}, id) ? store.data.billImages![id] : undefined, content = meta ? store.blobs.get(`bill:${id}`) : null
        const title = line(r?.title, 120) || 'Receipt'
        if (!meta || !content) return fail(404, `The receipt for ${title} is not stored here. Untick it, or add it again`)
        const inline = /^image\/(jpeg|png|gif)$/.test(meta.mime), cid = `receipt-${n + 1}@spendlens`
        const ext = meta.mime === 'application/pdf' ? 'pdf' : meta.mime === 'image/jpeg' ? 'jpg' : meta.mime.slice(6).replace(/\W.*/, '')
        files.push({ filename: `${title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'Receipt'}.${ext}`, content, contentType: meta.mime, ...(inline ? { cid } : {}) })
        shown.push({ title, ...(inline ? { src: `cid:${cid}` } : {}) })
      }
      if (files.reduce((a, f) => a + f.content.length, 0) > MAIL_FILES_MAX) return fail(413, 'These receipts are too big for one email. Untick some')
      mailed = mailed.filter(t => now() - t < 3600e3)
      if (mailed.length >= MAIL_PER_HOUR) return fail(429, 'Too many emails in the last hour. Try again later')
      mailed.push(now())
      try { await mail.sendPersonal({ to, subject, text, ...(model ? { html: emailHtml(model, shown) } : {}), ...(files.length ? { attachments: files } : {}), ...(replyTo ? { replyTo } : {}), ...(line(body?.fromName, 60) ? { fromName: line(body.fromName, 60) } : {}) }) }
      catch (e) { console.error(`[split] email failed: ${(e as Error).message}`); return fail(502, 'The email could not be sent. Check the email settings, or message them instead') }
      return ok({ ok: true })
    }
    if (method === 'GET' && path === '/invest') return ok(investPayload())
    if (method === 'POST' && path === '/invest/refresh') {
      const targets = body?.itemId ? items.filter(i => i.id === body.itemId) : items
      await Promise.all(targets.map(i => syncInvest(i, true)))
      return ok(investPayload())
    }
    if (method === 'GET' && path === '/market/news') {
      const t = (query.get('t') ?? '').slice(0, 20), n = (query.get('n') ?? '').slice(0, 120)
      if (!t && !n) return fail(400, 't or n is required')
      try { return ok({ headlines: await market.news(t, n) }) } catch (e) { return ok({ headlines: [], error: (e as Error).message }) }
    }
    if (method === 'GET' && path === '/market/quotes') {
      // items=NBIL:XNAS:CAD,SVR:XTSE:CAD  (ticker : MIC : the currency the broker reports it in)
      const reqs = (query.get('items') ?? '').split(',').filter(Boolean).slice(0, 15).map(x => x.split(':'))
      const out: Record<string, unknown> = {}
      await Promise.all(reqs.map(async ([t, mic, ccy]) => { if (/^[A-Za-z0-9.\-]{1,12}$/.test(t ?? '')) out[t] = await market.quote(t, mic || null, ccy || 'USD') }))
      return ok({ providers: market.quoteProviders, quotes: out })
    }
    if (method === 'GET' && path === '/market/fx') {
      const from = (query.get('from') ?? '').toUpperCase(), to = (query.get('to') ?? '').toUpperCase()
      if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) return fail(400, 'from and to must be 3-letter currency codes')
      const date = query.get('date')
      // 1999-01-04 is the first day of the reference rates; the round trip rejects days like 02-30
      if (date !== null && !(/^\d{4}-\d{2}-\d{2}$/.test(date) && date >= '1999-01-04' && new Date(`${date}T00:00:00Z`).toJSON()?.startsWith(date))) return fail(400, 'date must be YYYY-MM-DD, 1999-01-04 or later')
      if (from === to) return ok({ rate: 1, date: '' })
      try { return ok(await market.fx(from, to, date ?? undefined)) } catch (e) { return fail(502, (e as Error).message) }
    }
    if (method === 'GET' && path === '/market/history') {
      const t = (query.get('t') ?? '').slice(0, 20)
      if (!t) return fail(400, 't is required')
      return ok(await market.history(t, query.get('mic')))
    }
    if (method === 'GET' && path === '/transactions') {
      const txns: (BankTxn & { itemId: string })[] = []
      for (const i of items) for (const t of Object.values(i.txns)) txns.push({ ...t, itemId: i.id })
      return ok({ items: items.map(summary), txns, splitwise: { ...swSummary(store.data.splitwise), records: Object.values(store.data.splitwise?.records ?? {}) } })
    }
    if (method === 'POST' && path === '/splitwise/connect') {
      const apiKey = String(body?.apiKey ?? '').trim()
      if (!/^[A-Za-z0-9_\-]{20,80}$/.test(apiKey)) return fail(400, 'That does not look like a Splitwise API key.')
      const me = await splitwise.me(apiKey)
      store.data.splitwise = { apiKey, userId: me.id, name: me.name, currency: me.currency, connectedAt: now(), lastSync: null, status: 'ok', error: null, cursor: null, records: {} }
      await syncSplitwise(true)
      return ok({ splitwise: swSummary(store.data.splitwise) })
    }
    if (method === 'POST' && path === '/splitwise/sync') {
      if (!store.data.splitwise) return fail(404, 'Splitwise is not connected')
      await syncSplitwise(body?.full === true)
      return ok({ splitwise: swSummary(store.data.splitwise) })
    }
    if (method === 'DELETE' && path === '/splitwise') {
      delete store.data.splitwise
      store.save()
      return ok({ splitwise: swSummary(undefined) })
    }
    const del = path.match(/^\/items\/([\w-]+)$/)
    if (method === 'DELETE' && del) {
      const item = store.data.items[del[1]]
      if (!item) return fail(404, 'Unknown connection')
      try { await providerOf(item)?.remove(item.accessToken) } catch { /* still remove it locally */ }
      delete store.data.items[item.id]
      store.save()
      return ok({ items: Object.values(store.data.items).map(summary) })
    }
    return fail(404, 'Not found')
  }

  /** Node/connect-style middleware mounted at /api/bank */
  return async function handler(req: IncomingMessage, res: ServerResponse, next?: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/api/bank')) { next?.(); return }
    const send = (o: Out) => { res.statusCode = o.status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o.body)) }
    const method = req.method ?? 'GET'
    // This API can move money data around: only accept calls made by this app on this host.
    const origin = req.headers.origin
    if (origin) { try { if (new URL(origin).host !== req.headers.host) return send(fail(403, 'Cross-origin requests are not allowed')) } catch { return send(fail(403, 'Bad origin')) } }
    if (method !== 'GET' && req.headers['x-spendlens'] !== '1') return send(fail(403, 'Missing X-SpendLens header'))
    try {
      let body: any = null
      if (method === 'POST') {
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(c as Buffer)
        const text = Buffer.concat(chunks).toString('utf8')
        body = text ? JSON.parse(text) : {}
      }
      send(await route(method, url.pathname.slice('/api/bank'.length) || '/', body, url.searchParams))
    } catch (e) {
      if (e instanceof SplitwiseError) return send(fail(e.status, e.message))
      const pe = e instanceof PlaidError ? e : null
      send(fail(pe?.status && pe.status < 500 ? pe.status : 502, (e as Error).message, pe ? { code: pe.code } : {}))
    }
  }
}
