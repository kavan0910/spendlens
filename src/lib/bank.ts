import type { EmailModel } from './splitEmail'
import { REMITTANCE, categorize, kindOf, merchantOf, ruleFor } from './categorize'
import { dedupe } from './dedupe'
import type { InvestPayload, QuotesPayload } from './invest'
import type { Headline } from './sentiment'
import type { PricePoint } from './risk'
import type { SwPayload, SwStatus } from './splitwise'
import type { Txn } from './types'

/* Client side of the bank connection: talks to /api/bank (same origin), maps provider data to SpendLens. */

export interface BankAccount { id: string; name: string; mask: string | null; type: string; subtype: string | null; balance: number | null; currency: string | null }
export interface BankItem {
  id: string; provider: 'plaid' | 'demo'; institution: { name: string; id: string | null }; accounts: BankAccount[]
  lastSync: number | null; status: 'new' | 'ok' | 'pending' | 'login_required' | 'error'; error: string | null; count: number
  investStatus?: 'ok' | 'consent_required' | 'error' | null
  refreshedAt?: number | null; refreshNote?: string | null
  newest?: string | null; pendingCount?: number
}
/** The connection the Mac can sign in to by itself, and how that is going. */
export interface AutoReconnect { itemId: string; state: 'idle' | 'running' | 'signed-in' | 'not-needed' | 'failed'; why: string | null }
export interface BankStatus { autoReconnect?: AutoReconnect | null; configured: boolean; env: string | null; demo: string[]; items: BankItem[]; splitwise?: SwStatus }
export interface ServerTxn {
  id: string; itemId: string; accountId: string; date: string; description: string; amount: number
  currency: string | null; pending: boolean; merchant: string | null; pfc: { primary: string; detailed: string } | null
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch('/api/bank' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(method !== 'GET' ? { 'x-spendlens': '1' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let j: any = null
  try { j = JSON.parse(text) } catch { /* not JSON: API not available (static hosting) */ }
  if (!r.ok || j === null) throw Object.assign(new Error(j?.error ?? `Bank API unavailable (${r.status})`), { code: j?.error, status: r.status })
  return j as T
}

export const bank = {
  status: () => call<BankStatus>('GET', '/status'),
  transactions: () => call<{ items: BankItem[]; txns: ServerTxn[]; splitwise?: SwPayload }>('GET', '/transactions'),
  splitEmailReady: () => call<{ configured: boolean }>('GET', '/split/email'),
  splitEmail: (m: { to: string; subject: string; text: string; email?: EmailModel; receipts?: { id: string; title: string }[]; replyTo?: string; fromName?: string }) => call<{ ok: true }>('POST', '/split/email', m),
  /** refresh: also ask the banks to fetch from the bank right now (manual Sync only: Plaid bills it per call). */
  sync: (itemId?: string, refresh = false) => call<{ items: BankItem[]; refreshing?: boolean }>('POST', '/sync', { ...(itemId ? { itemId } : {}), ...(refresh ? { refresh: true } : {}) }),
  reconnect: (itemId: string) => call<{ autoReconnect: AutoReconnect }>('POST', '/reconnect', { itemId }),
  reconnectState: () => call<{ autoReconnect: AutoReconnect | null }>('GET', '/reconnect'),
  linkToken: (itemId?: string, investments?: boolean) => call<{ link_token: string }>('POST', '/link-token', itemId ? { itemId, ...(investments ? { investments: true } : {}) } : {}),
  exchange: (public_token: string, institution?: { name?: string; institution_id?: string }) => call<{ item: BankItem }>('POST', '/exchange', { public_token, institution }),
  demo: (key: string) => call<{ item: BankItem }>('POST', '/demo', { key }),
  remove: (id: string) => call<{ items: BankItem[] }>('DELETE', `/items/${id}`),
  splitwiseConnect: (apiKey: string) => call<{ splitwise: SwStatus }>('POST', '/splitwise/connect', { apiKey }),
  splitwiseSync: (full = false) => call<{ splitwise: SwStatus }>('POST', '/splitwise/sync', { full }),
  splitwiseRemove: () => call<{ splitwise: SwStatus }>('DELETE', '/splitwise'),
}

/** Plaid's "personal finance category" -> a SpendLens category (or null when there is no useful mapping). */
export function plaidCategory(pfc: { primary: string; detailed: string } | null): string | null {
  if (!pfc) return null
  const { primary: p, detailed: d } = pfc
  if (d === 'INCOME_WAGES') return 'Salary'
  if (p === 'INCOME') return 'Other Income'
  if (d === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT') return 'Credit Card Payments'
  if (d.endsWith('ACCOUNT_TRANSFER') || d.endsWith('_SAVINGS')) return 'Transfers'
  if (d.includes('INVESTMENT_AND_RETIREMENT')) return 'Investments'
  if (d === 'TRANSFER_OUT_WITHDRAWAL') return 'Cash'
  if (p === 'TRANSFER_IN') return 'Other Income'
  if (p === 'TRANSFER_OUT') return 'Other'
  if (p === 'LOAN_PAYMENTS') return d.includes('MORTGAGE') ? 'Housing' : 'Other'
  if (d === 'RENT_AND_UTILITIES_RENT') return 'Housing'
  if (p === 'RENT_AND_UTILITIES') return 'Utilities'
  if (d === 'FOOD_AND_DRINK_GROCERIES') return 'Groceries'
  if (p === 'FOOD_AND_DRINK') return 'Dining'
  const byPrimary: Record<string, string> = {
    GENERAL_MERCHANDISE: 'Shopping', HOME_IMPROVEMENT: 'Shopping', ENTERTAINMENT: 'Entertainment', MEDICAL: 'Health', PERSONAL_CARE: 'Health',
    TRANSPORTATION: 'Transport', TRAVEL: 'Travel', BANK_FEES: 'Fees & Charges', GOVERNMENT_AND_NON_PROFIT: 'Other', GENERAL_SERVICES: 'Other',
  }
  return byPrimary[p] ?? null
}

/**
 * Order of precedence:
 *  1. the user's own rules
 *  2. the bank says it is a card bill payment -> Credit Card Payments (spending) when it leaves a bank account;
 *     the card's own "payment received" line and prepaid "Card Load" top-ups -> Transfers
 *     the bank says it is a move between your own accounts -> Transfers
 *     (except e-Transfers: banks often label those "account transfer" although they go to other people)
 *  3. the bank says it is investing -> Investments
 *  4. our keyword rules, then the provider's guess
 *  A non-payment credit on a credit card (cash back, refund) reduces spending; it is not income.
 */
export function categoryFor(description: string, amount: number, pfc: ServerTxn['pfc'], rules: Record<string, string>, opts: { credit?: boolean } = {}): string {
  const rule = rules[merchantOf(description)]
  if (rule) return ruleFor(rule, amount)
  let guess = plaidCategory(pfc)
  // EQ Bank names every card purchase "Merchant Transaction", and Plaid often files those under transfers: they are spending
  if (guess === 'Transfers' && amount < 0 && /^merchant transaction\b/i.test(description)) guess = null
  if (guess === 'Credit Card Payments') guess = amount > 0 || opts.credit || /\bcard load\b/i.test(description) ? 'Transfers' : guess
  if (guess === 'Credit Card Payments') return guess
  if (guess === 'Transfers' && !/e-?transfer/i.test(description) && !REMITTANCE.test(description)) return 'Transfers'
  if (guess === 'Investments') return 'Investments'
  const ours = categorize(description, amount)
  let cat = ours !== 'Other' && ours !== 'Other Income' ? ours : guess ?? ours
  if (kindOf(cat) === 'income' && amount < 0) cat = 'Other'
  if (amount > 0 && cat === 'Other') cat = 'Other Income'
  if (opts.credit && amount > 0 && kindOf(cat) === 'income' && cat !== 'Salary') cat = 'Other'
  return cat
}

export const accountLabel = (item: BankItem | undefined, accountId: string) => {
  const a = item?.accounts.find(x => x.id === accountId)
  return [item?.institution.name.replace(/ \(simulated\)$/, ''), a?.name, a?.mask ? `••${a.mask}` : ''].filter(Boolean).join(' ')
}

/**
 * Fold the server's transaction set into the local list:
 * new ones are categorised, existing ones keep the category the user may have changed,
 * and ones that disappeared (pending -> posted, disconnected accounts) are dropped.
 */
const DAY = 86400000

export function mergeBank(existing: Txn[], server: ServerTxn[], items: BankItem[], rules: Record<string, string>): Txn[] {
  const byId = new Map(server.map(t => [t.id, t]))
  const itemOf = new Map(items.map(i => [i.id, i]))
  const kept = existing.filter(t => !t.id.startsWith('bank:') || byId.has(t.id))
  const have = new Map(kept.map(t => [t.id, t]))
  const isCredit = (s: ServerTxn) => itemOf.get(s.itemId)?.accounts.find(a => a.id === s.accountId)?.type === 'credit'
  const out: Txn[] = kept.map(t => {
    const s = byId.get(t.id)
    if (!s) return t
    // re-categorise automatically-categorised rows so improvements apply to history too; user choices are kept
    const category = t.manual ? t.category : categoryFor(s.description, s.amount, s.pfc, rules, { credit: isCredit(s) })
    return { ...t, date: s.date, amount: s.amount, description: s.description, pending: s.pending, category }
  })
  const incoming: Txn[] = []
  for (const s of server) {
    if (have.has(s.id)) continue
    const item = itemOf.get(s.itemId)
    incoming.push({
      id: s.id, date: s.date, description: s.description, amount: s.amount,
      category: categoryFor(s.description, s.amount, s.pfc, rules, { credit: isCredit(s) }),
      source: item?.institution.name ?? 'Bank', account: accountLabel(item, s.accountId), accountId: s.accountId,
      pending: s.pending, currency: s.currency,
    })
  }
  // skip anything already present, e.g. a statement you uploaded for the same account
  out.push(...dedupe(out, incoming).fresh)
  return linkCardPayments(linkOwnTransfers(out, items), items).sort((a, b) => b.date.localeCompare(a.date))
}

/**
 * Money that leaves one connected account and arrives in another connected account (same amount and currency,
 * within 5 days) never left you: the arriving side is not income, and the leaving side is not spending.
 * Moves into savings/investments keep that label on the leaving side, so they still count once as invested.
 * Credit card accounts are handled by linkCardPayments. Categories you picked by hand are never changed.
 */
export function linkOwnTransfers(txns: Txn[], items: BankItem[]): Txn[] {
  const credit = new Set(items.flatMap(i => i.accounts.filter(a => a.type === 'credit').map(a => a.id)))
  const ok = (t: Txn) => t.id.startsWith('bank:') && !!t.accountId && !credit.has(t.accountId) && !t.manual && t.category !== 'Credit Card Payments'
  const cents = (n: number) => Math.round(n * 100)
  const outs = txns.filter(t => ok(t) && t.amount < 0)
  const used = new Set<string>()
  const pair = new Map<string, string>()   // id -> new category
  for (const inn of txns.filter(t => ok(t) && t.amount > 0).sort((a, b) => a.date.localeCompare(b.date))) {
    const when = Date.parse(inn.date)
    const out = outs
      .filter(o => !used.has(o.id) && o.accountId !== inn.accountId && (o.currency ?? '') === (inn.currency ?? '') && cents(-o.amount) === cents(inn.amount) && Math.abs(Date.parse(o.date) - when) <= 5 * DAY)
      .sort((a, b) => Math.abs(Date.parse(a.date) - when) - Math.abs(Date.parse(b.date) - when))[0]
    if (!out) continue
    used.add(out.id)
    pair.set(inn.id, 'Transfers')
    if (kindOf(out.category) !== 'saving') pair.set(out.id, 'Transfers')
  }
  return pair.size ? txns.map(t => (pair.has(t.id) && t.category !== pair.get(t.id) ? { ...t, category: pair.get(t.id)! } : t)) : txns
}

/**
 * A card bill paid from a bank account is spending only when we cannot see that card's purchases.
 * When the same amount shows up as "payment received" on a connected card within a week, the purchases
 * on the card already count, so the bill payment is flagged `cardPaid` and left out of the totals.
 * Recomputed from scratch on every merge, so connecting or removing the card updates it.
 */
export function linkCardPayments(txns: Txn[], items: BankItem[]): Txn[] {
  const credit = new Set(items.flatMap(i => i.accounts.filter(a => a.type === 'credit').map(a => a.id)))
  const received = txns.filter(t => t.amount > 0 && t.accountId && credit.has(t.accountId) && kindOf(t.category) === 'transfer')
  const used = new Set<string>()
  const cents = (n: number) => Math.round(n * 100)
  return txns.map(t => {
    if (t.category !== 'Credit Card Payments' || t.amount >= 0 || (t.accountId && credit.has(t.accountId))) return t.cardPaid ? { ...t, cardPaid: undefined } : t
    const when = Date.parse(t.date)
    const match = received
      .filter(r => !used.has(r.id) && cents(r.amount) === cents(-t.amount) && Math.abs(Date.parse(r.date) - when) <= 7 * DAY)
      .sort((a, b) => Math.abs(Date.parse(a.date) - when) - Math.abs(Date.parse(b.date) - when))[0]
    if (match) used.add(match.id)
    const cardPaid = match?.id
    return cardPaid === t.cardPaid ? t : { ...t, cardPaid }
  })
}

export const acctOf = (t: Txn) => t.account ?? t.source

export function ago(ts: number | null, now = Date.now()) {
  if (!ts) return 'never'
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}

/* ---- Plaid Link (loaded on demand from Plaid's CDN) ---- */
declare global { interface Window { Plaid?: { create(cfg: Record<string, unknown>): { open(): void; destroy(): void } } } }
let linkScript: Promise<void> | null = null
export function loadPlaidLink(): Promise<NonNullable<Window['Plaid']>> {
  if (window.Plaid) return Promise.resolve(window.Plaid)
  linkScript ??= new Promise<void>((res, rej) => {
    const s = document.createElement('script')
    s.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js'
    s.onload = () => res(); s.onerror = () => { linkScript = null; rej(new Error('Could not load Plaid Link. Check your connection or ad blocker.')) }
    document.head.appendChild(s)
  })
  return linkScript.then(() => window.Plaid!)
}
export const LINK_TOKEN_KEY = 'spendlens:plaid-link-token'

export type HistoryResponse = { available: true; symbol: string; points: PricePoint[] } | { available: false; reason: 'no_key' | 'rate_limited' | 'unknown_symbol' | 'error' }
export const invest = {
  get: () => call<InvestPayload>('GET', '/invest'),
  refresh: (itemId?: string) => call<InvestPayload>('POST', '/invest/refresh', itemId ? { itemId } : {}),
  news: (ticker: string, name: string) => call<{ headlines: Headline[]; error?: string }>('GET', `/market/news?t=${encodeURIComponent(ticker)}&n=${encodeURIComponent(name)}`),
  settingsGet: () => call<{ settings: import('./settingsSync').Settings | null; updatedAt: number }>('GET', '/settings'),
  billImageIds: () => call<{ ids: string[] }>('GET', '/bill-images'),
  billImageGet: (id: string) => call<{ mime: string; data: string }>('GET', `/bill-image?id=${encodeURIComponent(id)}`),
  billImagePut: (id: string, mime: string, data: string) => call<{ ok: true }>('POST', '/bill-image', { id, mime, data }),
  billImageDel: (id: string) => call<{ ok: true }>('DELETE', `/bill-image?id=${encodeURIComponent(id)}`),
  settingsMerge: (settings: unknown) => call<{ settings: import('./settingsSync').Settings; updatedAt: number }>('POST', '/settings', { settings, mode: 'merge', prefer: 'server' }),
  settingsReplace: (settings: unknown) => call<{ settings: import('./settingsSync').Settings; updatedAt: number }>('POST', '/settings', { settings, mode: 'replace' }),
  quotes: (items: string[]) => call<QuotesPayload>('GET', `/market/quotes?items=${encodeURIComponent(items.join(','))}`),
  fx: (from: string, to: string, date?: string) => call<{ rate: number; date: string }>('GET', `/market/fx?from=${from}&to=${to}${date ? `&date=${date}` : ''}`),
  history: (ticker: string, mic?: string | null) => call<HistoryResponse>('GET', `/market/history?t=${encodeURIComponent(ticker)}${mic ? `&mic=${encodeURIComponent(mic)}` : ''}`),
}
