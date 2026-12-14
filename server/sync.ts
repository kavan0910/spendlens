import { fromPlaid, PlaidError, type InvestmentsResult, type PlaidProvider, type Provider, type RawAccount } from './plaid.ts'
import { SplitwiseError, type SplitwiseClient, type SwExpense } from './splitwise.ts'
import type { BankAccount, InvestData, Item, Snapshot, Store, SwRecord } from './store.ts'

export interface SyncerDeps { store: Store; plaid: PlaidProvider | null; demo: Provider; now?: () => number; splitwise?: SplitwiseClient }

const mapAccounts = (raw: RawAccount[]): BankAccount[] => raw.map(a => ({
  id: a.account_id, name: a.official_name || a.name, mask: a.mask ?? null, type: a.type, subtype: a.subtype ?? null,
  balance: a.balances?.current ?? null, currency: a.balances?.iso_currency_code ?? null,
}))

const HOUR = 3600e3
const REFRESH_EVERY = 10 * 60e3
/** Banks where an instant refresh makes the bank ask for a one-time code every time: they only get the ordinary sync. */
const NO_INSTANT_REFRESH = /american express|amex/i
export const allowsInstantRefresh = (i: Pick<Item, 'institution'>) => !NO_INSTANT_REFRESH.test(i.institution.name)
const ymd = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const isInvAccount = (a: RawAccount) => a.type === 'investment' || a.type === 'brokerage'

/** Turn Plaid's investments response into our stored shape. */
export function normalizeInvest(r: InvestmentsResult, accounts: BankAccount[]) {
  const ccyOf = new Map(accounts.map(a => [a.id, a.currency ?? '']))
  return {
    holdings: r.holdings.map(h => ({
      accountId: h.account_id, securityId: h.security_id, quantity: h.quantity, price: h.institution_price, value: h.institution_value,
      costBasis: h.cost_basis ?? null, currency: h.iso_currency_code ?? h.unofficial_currency_code ?? ccyOf.get(h.account_id) ?? '', priceAsOf: h.institution_price_as_of ?? null,
    })),
    securities: Object.fromEntries(r.securities.map(x => [x.security_id, {
      id: x.security_id, name: x.name || x.ticker_symbol || 'Unknown security', ticker: x.ticker_symbol ?? null, type: x.type ?? 'other',
      isCash: !!x.is_cash_equivalent || x.type === 'cash', currency: x.iso_currency_code ?? null, mic: x.market_identifier_code ?? null, sector: x.sector ?? null, industry: x.industry ?? null,
    }])),
    txns: r.transactions.map(t => ({
      id: t.investment_transaction_id, accountId: t.account_id, securityId: t.security_id ?? null, date: t.date, name: t.name, type: t.type, subtype: t.subtype,
      quantity: t.quantity, price: t.price, amount: t.amount, fees: t.fees ?? 0, currency: t.iso_currency_code ?? t.unofficial_currency_code ?? ccyOf.get(t.account_id) ?? null,
    })),
  }
}

/**
 * One value-history point per day. The account balance is the broker's own total (it includes cash that holdings do not itemise),
 * so it wins; holdings are only used for an account that reports no balance.
 */
export function makeSnapshot(date: string, accounts: BankAccount[], holdings: { accountId: string; value: number; currency: string }[]): Snapshot {
  const total: Record<string, number> = {}, byAcc: Record<string, number> = {}
  const held = new Map<string, { v: number; c: string }>()
  for (const h of holdings) { const e = held.get(h.accountId) ?? { v: 0, c: h.currency }; e.v += h.value; held.set(h.accountId, e) }
  const known = new Set<string>()
  for (const a of accounts) {
    const v = a.balance ?? held.get(a.id)?.v
    if (v == null) continue
    known.add(a.id)
    const c = a.currency ?? held.get(a.id)?.c ?? ''
    total[c] = (total[c] ?? 0) + v; byAcc[a.id] = v
  }
  for (const [id, h] of held) if (!known.has(id)) { total[h.c] = (total[h.c] ?? 0) + h.v; byAcc[id] = h.v }   // holdings in an account we have no record of
  return { date, total, accounts: byAcc }
}
export const addSnapshot = (list: Snapshot[], snap: Snapshot) => [...list.filter(x => x.date !== snap.date), snap].sort((a, b) => a.date.localeCompare(b.date)).slice(-1200)

/** Shared by the web API (manual / on-open syncs) and the scheduled daily job. */
/** The account owner's side of a Splitwise expense, or null when it should not be held (deleted, or they are not part of it). */
export function toRecord(e: SwExpense, userId: number): SwRecord | null {
  if (e.deleted_at) return null
  const mine = e.users?.find(u => u.user_id === userId)
  const paid = Number(mine?.paid_share ?? 0), owed = Number(mine?.owed_share ?? 0)
  if (!mine || (!paid && !owed)) return null
  return {
    id: e.id, date: String(e.date).slice(0, 10), description: e.description, cost: Number(e.cost) || 0, currency: e.currency_code ?? null,
    category: e.category?.name ?? null, payment: !!e.payment, groupId: e.group_id ?? null, paid, owed,
  }
}

/** Shared by the web API (manual / on-open syncs) and the scheduled daily job. */
export function createSyncer({ store, plaid, demo, now = Date.now, splitwise }: SyncerDeps) {
  const providerOf = (i: Item): Provider | null => (i.provider === 'demo' ? demo : plaid)

  /** Pull new/changed/removed transactions for one item and fold them into the store. Never throws. */
  async function syncOne(item: Item) {
    const prov = providerOf(item)
    if (!prov) { item.status = 'error'; item.error = 'Plaid is not configured on the server.'; return }
    try {
      const r = await prov.syncItem(item)
      const prefix = item.provider === 'demo' ? 'demo' : 'plaid'
      for (const t of [...r.added, ...r.modified]) {
        const n = fromPlaid(t)
        if (n) { n.id = `bank:${prefix}:${t.transaction_id}`; item.txns[n.id] = n }
      }
      for (const t of r.removed) delete item.txns[`bank:${prefix}:${t.transaction_id}`]
      item.cursor = r.cursor
      if (r.accounts.length) item.accounts = mapAccounts(r.accounts)
      if (item.demo) item.demo.calls++
      item.lastSync = now()
      // a brand-new connection often returns nothing until the bank has finished its first export
      const empty = !r.accounts.length && !Object.keys(item.txns).length
      item.status = empty ? 'pending' : 'ok'
      item.error = empty ? 'Your bank is still sending the first batch of transactions. This usually takes under a minute.' : null
    } catch (e) {
      const code = e instanceof PlaidError ? e.code : ''
      item.status = code === 'ITEM_LOGIN_REQUIRED' ? 'login_required' : code === 'PRODUCT_NOT_READY' ? 'pending' : 'error'
      item.error = code === 'PRODUCT_NOT_READY' ? 'Your bank is still sending the first batch of transactions. Try again in a minute.'
        : code === 'ITEM_LOGIN_REQUIRED' ? 'Your bank needs you to sign in again.' : (e as Error).message
    }
    store.save()
  }

  /**
   * Asks the bank for its newest transactions now (a manual "Sync"). Never throws.
   * Throttled per connection, because Plaid bills /transactions/refresh per call in production.
   * Returns true when a refresh was started, so the caller knows new rows may arrive shortly.
   */
  async function refreshOne(item: Item): Promise<boolean> {
    const prov = providerOf(item)
    if (!prov?.refresh || item.status === 'login_required' || !allowsInstantRefresh(item)) return false
    if (item.refreshedAt && now() - item.refreshedAt < REFRESH_EVERY) return false
    item.refreshedAt = now()
    try { await prov.refresh(item); item.refreshNote = null; return true }
    catch (e) {
      const code = e instanceof PlaidError ? e.code : ''
      // not on this Plaid plan / not supported by the bank: the ordinary sync still runs, it just can't be sped up
      item.refreshNote = /PRODUCT|NOT_ENABLED|NOT_SUPPORTED|INVALID_PRODUCT|NOT_AUTHORIZED/.test(code)
        ? 'Instant refresh is not enabled for this Plaid account, so new transactions appear when Plaid next checks your bank (a few times a day).'
        : (e as Error).message
      return false
    } finally { store.save() }
  }

  /**
   * Investments (RRSP/TFSA/brokerage). Throttled: holdings are pulled at most every 6 h (30 min while access is missing),
   * unless forced. Works without investments consent: balances still give us a daily value history.
   */
  async function syncInvest(item: Item, force = false) {
    const prov = providerOf(item)
    if (!prov?.accounts || !prov.investments) return
    const t = now(), cur = item.invest
    if (!force && cur?.asOf && t - cur.asOf < (cur.status === 'ok' ? 6 * HOUR : HOUR / 2)) return
    let accounts: BankAccount[]
    try {
      const inv = (await prov.accounts(item)).filter(isInvAccount)
      if (!inv.length) { delete item.invest; return }                 // an ordinary bank or card: nothing to do
      accounts = mapAccounts(inv)
    } catch { return }                                                // couldn't list accounts: try again next time
    const today = ymd(t)
    try {
      const r = await prov.investments(item, { start: ymd(t - 730 * 24 * HOUR), end: today })
      const n = normalizeInvest(r, accounts)
      const live = mapAccounts(r.accounts.filter(isInvAccount))
      const accts = live.length ? live : accounts
      item.invest = { status: 'ok', error: null, asOf: t, accounts: accts, ...n, snapshots: addSnapshot(cur?.snapshots ?? [], makeSnapshot(today, accts, n.holdings)) }
    } catch (e) {
      const code = e instanceof PlaidError ? e.code : ''
      const base: InvestData = cur ?? { status: 'error', error: null, asOf: null, accounts, holdings: [], securities: {}, txns: [], snapshots: [] }
      item.invest = {
        ...base, accounts, asOf: t,
        status: code === 'ADDITIONAL_CONSENT_REQUIRED' ? 'consent_required' : 'error',
        error: code === 'ADDITIONAL_CONSENT_REQUIRED' ? 'Plaid needs your permission to read your investment holdings.' : (e as Error).message,
        snapshots: addSnapshot(base.snapshots, makeSnapshot(today, accounts, base.holdings)),
      }
    }
    store.save()
  }

  /** Pull new and changed Splitwise expenses (and drop deleted ones). Never throws. */
  async function syncSplitwise(full = false) {
    const sw = store.data.splitwise
    if (!sw || !splitwise) return
    try {
      const since = full ? null : sw.cursor
      const rows = await splitwise.expenses(sw.apiKey, { updatedAfter: since })
      if (full) sw.records = {}
      let newest = sw.cursor
      for (const e of rows) {
        const r = toRecord(e, sw.userId)
        if (r) sw.records[e.id] = r; else delete sw.records[e.id]
        if (e.updated_at && (!newest || e.updated_at > newest)) newest = e.updated_at
      }
      sw.cursor = newest; sw.lastSync = now(); sw.status = 'ok'; sw.error = null
    } catch (e) {
      sw.status = e instanceof SplitwiseError && e.status === 401 ? 'unauthorized' : 'error'
      sw.error = (e as Error).message
    }
    store.save()
  }

  return {
    providerOf, syncOne, syncInvest, syncSplitwise, refreshOne,
    syncAll: async (opts: { forceInvest?: boolean } = {}) => {
      await Promise.all([...Object.values(store.data.items).map(async i => { await syncOne(i); await syncInvest(i, !!opts.forceInvest) }), syncSplitwise()])
    },
  }
}

export interface JobItemReport {
  name: string; status: Item['status']; error: string | null
  investStatus: 'ok' | 'consent_required' | 'error' | null   // investment accounts (RRSP/TFSA...) if this connection has any
  before: number; after: number; added: number; removed: number
  newIn: number; newOut: number            // money in / out among the newly added transactions
  newest: string | null                    // date of the newest transaction held
}
export interface JobReport { at: number; durationMs: number; ok: boolean; needsAttention: string[]; items: JobItemReport[] }

/** Sync every connection once and say what changed. */
export async function runSyncJob(deps: SyncerDeps): Promise<JobReport> {
  const now = deps.now ?? Date.now
  const t0 = now()
  const syncer = createSyncer(deps)
  const items = Object.values(deps.store.data.items)
  const before = new Map(items.map(i => [i.id, new Set(Object.keys(i.txns))]))
  await syncer.syncAll({ forceInvest: true })   // the daily run also records today's portfolio value
  const rows: JobItemReport[] = Object.values(deps.store.data.items).map(i => {
    const had = before.get(i.id) ?? new Set<string>()
    const ids = Object.keys(i.txns)
    const fresh = ids.filter(id => !had.has(id)).map(id => i.txns[id])
    return {
      name: i.institution.name, status: i.status, error: i.error, investStatus: i.invest?.status ?? null,
      before: had.size, after: ids.length, added: fresh.length, removed: [...had].filter(id => !(id in i.txns)).length,
      newIn: fresh.filter(t => t.amount > 0).reduce((a, t) => a + t.amount, 0),
      newOut: fresh.filter(t => t.amount < 0).reduce((a, t) => a - t.amount, 0),
      newest: ids.length ? ids.map(id => i.txns[id].date).sort().pop()! : null,
    }
  })
  const needsAttention = rows.filter(r => r.status === 'login_required' || r.status === 'error').map(r => `${r.name}: ${r.error ?? r.status}`)
  const sw = deps.store.data.splitwise
  if (sw && sw.status !== 'ok') needsAttention.push(`Splitwise: ${sw.error ?? sw.status}`)
  return { at: t0, durationMs: now() - t0, ok: needsAttention.length === 0, needsAttention, items: rows }
}

export function formatReport(r: JobReport): string {
  const when = new Date(r.at).toLocaleString()
  const lines = [`SpendLens sync · ${when} · ${r.ok ? 'OK' : 'NEEDS ATTENTION'} · ${r.durationMs} ms`]
  if (!r.items.length) lines.push('  No connected accounts. Connect one in the app (Accounts).')
  for (const i of r.items) {
    const d = [i.added && `+${i.added} new`, i.removed && `-${i.removed} replaced/removed`].filter(Boolean).join(', ') || 'no changes'
    lines.push(`  ${i.status === 'ok' ? '✓' : '✗'} ${i.name}: ${d} (${i.after} total, latest ${i.newest ?? 'n/a'})${i.investStatus ? ` · investments: ${i.investStatus === 'ok' ? 'synced' : i.investStatus === 'consent_required' ? 'needs your permission (Investments tab)' : 'error'}` : ''}${i.error ? ` — ${i.error}` : ''}`)
  }
  return lines.join('\n')
}
