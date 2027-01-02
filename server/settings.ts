/* Your choices (rules, custom categories, exchange rates, net deposits, manual category picks) kept on the server so every device sees the same numbers. */
import { mergeSplits, sanitizeSplits, type Splits } from '../src/lib/split.ts'

export interface Settings {
  rules: Record<string, string>
  customCategories: { name: string; color: string; kind: string }[]
  fx: Record<string, number>
  netDeposits: Record<string, number>
  goals?: Record<string, number>      // goal targets, e.g. { save: 0.2, invest: 0.1 } (shares of income)
  overrides: Record<string, string>        // transaction id -> category the user chose
  currency: string
  added: HandTxn[]                         // transactions typed in by hand (ids start with "manual:")
  removed: string[]                        // hand-added ids that were deleted, so another device does not bring them back
  bills: Record<string, BillRec>           // transaction id -> the bill attached to it (items; the photo is stored separately)
  billsGone: Record<string, number>        // transaction id -> when its bill was removed, so another device does not bring it back
  splits: Splits                           // shared trip expenses and repayments
  splitsGone: Record<string, number>       // record id -> when it was removed, so another device does not bring it back
}
export interface BillRec { merchant: string; date: string; currency: string; items: { name: string; qty: number; price: number }[]; tax: number; total: number; note?: string; hasImage?: boolean; at: number }
export interface HandTxn { id: string; date: string; description: string; amount: number; category: string; source: string; account?: string; currency?: string | null; manual: true }
export const emptySettings = (): Settings => ({ rules: {}, customCategories: [], fx: {}, netDeposits: {}, goals: {}, overrides: {}, currency: '', added: [], removed: [], bills: {}, billsGone: {}, splits: {}, splitsGone: {} })

const rec = <T>(v: unknown, ok: (x: unknown) => x is T, max = 20000): Record<string, T> => {
  const out: Record<string, T> = {}
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v as object).slice(0, max)) if (k.length < 300 && ok(x)) out[k] = x
  return out
}
const isStr = (x: unknown): x is string => typeof x === 'string' && x.length < 200
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

const handTxn = (x: any): HandTxn | null => {
  if (!x || typeof x.id !== 'string' || !x.id.startsWith('manual:') || x.id.length > 80 || !/^\d{4}-\d{2}-\d{2}$/.test(x.date) || !isStr(x.description) || !isNum(x.amount) || !isStr(x.category) || !isStr(x.source)) return null
  return { id: x.id, date: x.date, description: x.description, amount: x.amount, category: x.category, source: x.source, ...(isStr(x.account) ? { account: x.account } : {}), ...(isStr(x.currency) ? { currency: x.currency } : {}), manual: true }
}

const txt = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '')
const billRec = (x: any): x is BillRec => !!x && typeof x === 'object' && isNum(x.at) && Array.isArray(x.items)
const cleanBill = (x: any): BillRec => ({
  merchant: txt(x.merchant, 200), date: txt(x.date, 10), currency: txt(x.currency, 3),
  items: x.items.slice(0, 500).filter((i: any) => i && typeof i.name === 'string').map((i: any) => ({ name: i.name.slice(0, 200), qty: isNum(i.qty) ? i.qty : 1, price: isNum(i.price) ? i.price : 0 })),
  tax: isNum(x.tax) ? x.tax : 0, total: isNum(x.total) ? x.total : 0, at: x.at,
  ...(typeof x.note === 'string' && x.note ? { note: x.note.slice(0, 2000) } : {}), ...(x.hasImage === true ? { hasImage: true } : {}),
})

/** Accepts only well formed data of a sane size. */
export function sanitizeSettings(v: any): Settings {
  const cats = Array.isArray(v?.customCategories) ? v.customCategories.filter((c: any) => c && isStr(c.name) && isStr(c.color) && isStr(c.kind)).slice(0, 200).map((c: any) => ({ name: c.name, color: c.color, kind: c.kind })) : []
  return { rules: rec(v?.rules, isStr), customCategories: cats, fx: rec(v?.fx, isNum, 50), netDeposits: rec(v?.netDeposits, isNum, 200), goals: rec(v?.goals, (n: unknown): n is number => isNum(n) && n >= 0 && n <= 1, 10), overrides: rec(v?.overrides, isStr), currency: isStr(v?.currency) ? v.currency : '',
    added: Array.isArray(v?.added) ? v.added.slice(0, 2000).map(handTxn).filter((t: HandTxn | null): t is HandTxn => !!t) : [],
    removed: Array.isArray(v?.removed) ? v.removed.filter((i: unknown) => typeof i === 'string' && i.length < 80).slice(0, 2000) : [],
    bills: Object.fromEntries(Object.entries(rec(v?.bills, billRec, 5000)).map(([k, b]) => [k, cleanBill(b)])), billsGone: rec(v?.billsGone, isNum, 5000),
    ...sanitizeSplits(v?.splits, v?.splitsGone) }
}

/**
 * mode "merge"   (a device opening the app): union of both, `prefer` decides ties. Never loses anything from either side.
 * mode "replace" (that device then edits): the incoming settings are the truth, so deleted rules stay deleted.
 */
/**
 * Bills are never dropped because one side lacks them: only a removal record (billsGone) newer than the bill removes it.
 * So an older app version or a device that never had a bill cannot wipe it by saving its settings.
 */
export function mergeBills(a: Pick<Settings, 'bills' | 'billsGone'>, b: Pick<Settings, 'bills' | 'billsGone'>): Pick<Settings, 'bills' | 'billsGone'> {
  const billsGone: Record<string, number> = { ...(a.billsGone ?? {}) }
  for (const [k, t] of Object.entries(b.billsGone ?? {})) billsGone[k] = Math.max(t, billsGone[k] ?? 0)
  const bills: Record<string, BillRec> = {}
  for (const src of [a.bills ?? {}, b.bills ?? {}]) for (const [k, x] of Object.entries(src)) if (!bills[k] || x.at >= bills[k].at) bills[k] = x
  for (const [k, x] of Object.entries(bills)) { if ((billsGone[k] ?? 0) >= x.at) delete bills[k]; else delete billsGone[k] }
  return { bills, billsGone }
}

export function combine(server: Settings | null, incoming: Settings, mode: 'merge' | 'replace', prefer: 'server' | 'incoming' = 'server'): Settings {
  if (!server) return incoming
  if (mode === 'replace') return { ...incoming, ...mergeBills(server, incoming), ...mergeSplits(server, incoming) }   // like bills: a stale tab must not wipe splits
  const [lo, hi] = prefer === 'server' ? [incoming, server] : [server, incoming]       // hi wins ties
  const byName = new Map<string, Settings['customCategories'][number]>()
  for (const c of [...lo.customCategories, ...hi.customCategories]) byName.set(c.name, c)
  const removed = [...new Set([...(lo.removed ?? []), ...(hi.removed ?? [])])].slice(-2000)
  const gone = new Set(removed)
  const added = new Map<string, HandTxn>()
  for (const t of [...(lo.added ?? []), ...(hi.added ?? [])]) if (!gone.has(t.id)) added.set(t.id, t)
  // bills: the newest edit of each wins; a removal wins over any edit made before it
  const { bills, billsGone } = mergeBills(lo, hi)
  return {
    added: [...added.values()], removed, bills, billsGone, ...mergeSplits(lo, hi),
    rules: { ...lo.rules, ...hi.rules }, fx: { ...lo.fx, ...hi.fx }, netDeposits: { ...lo.netDeposits, ...hi.netDeposits }, goals: { ...lo.goals, ...hi.goals }, overrides: { ...lo.overrides, ...hi.overrides },
    customCategories: [...byName.values()], currency: hi.currency || lo.currency,
  }
}
