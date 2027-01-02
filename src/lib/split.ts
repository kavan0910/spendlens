import type { Txn } from './types.ts'

/*
 * Split: money you paid for other people, and what they still owe you.
 *  - You are always the one who paid. Each expense is divided between you ("me") and the people on the trip.
 *  - Debts are kept in the trip's home currency (what friends pay you back in). Every foreign expense keeps its OWN rate,
 *    so a debt never drifts when the exchange rate moves. In order: what your card really charged, a rate you typed,
 *    the trip's cash rate (cash only), the reference rate saved on the day of the expense. No rate = not converted, and said so.
 *  - All sums are done in whole cents. Shares always add up exactly to the total; a leftover cent is yours, not a friend's.
 *  - Your spending counts only your share (see applySplits), and a repayment is neither income nor a refund.
 */
export const ME = 'me'
export type Method = 'card' | 'cash'
export interface SplitPerson { id: string; name: string }
export interface SplitTrip { id: string; kind: 'trip'; at: number; name: string; home: string; people: SplitPerson[]; cashRates?: Record<string, number>; createdAt: number }
export type SplitRule = { mode: 'equal'; among: string[] } | { mode: 'exact'; amounts: Record<string, number> }   // exact: in the expense's currency
export interface SplitExpense {
  id: string; kind: 'expense'; at: number; tripId: string; date: string; description: string
  amount: number            // positive, in `currency`
  currency: string; method: Method; category: string; split: SplitRule
  txnId?: string            // the bank or hand-added transaction this came from (its details are copied here, so the debt outlives it)
  charged?: number          // what your card really took, in the home currency
  rate?: number             // a rate you typed: home currency per 1 unit
  refRate?: number          // reference rate on the day of the expense, saved once
  skipMine?: boolean        // do not count your share as spending (for example the cash withdrawal already counts)
}
export interface SplitPayment { id: string; kind: 'payment'; at: number; tripId: string; personId: string; date: string; amount: number; currency: string; method: 'etransfer' | 'cash' | 'other'; rate?: number; txnId?: string }
export type SplitRec = SplitTrip | SplitExpense | SplitPayment
export type Splits = Record<string, SplitRec>

export const newId = (kind: SplitRec['kind']) => `${kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
export const cents = (n: number) => Math.round((n + Number.EPSILON * Math.sign(n)) * 100)

/** Divides whole cents by weight so the parts add up exactly. Leftover cents go to the largest remainders; you come first in a tie. */
export function allocate(total: number, weights: Record<string, number>): Record<string, number> {
  const ids = Object.keys(weights).filter(k => weights[k] > 0)
  const sum = ids.reduce((a, k) => a + weights[k], 0)
  if (!ids.length || !(sum > 0)) return {}
  const parts = ids.map((id, i) => { const x = total * weights[id] / sum, f = Math.floor(x + 1e-9); return { id, i, f, r: x - f } })
  let left = total - parts.reduce((a, p) => a + p.f, 0)
  const order = [...parts].sort((a, b) => (Math.abs(b.r - a.r) > 1e-7 ? b.r - a.r : Number(b.id === ME) - Number(a.id === ME) || a.i - b.i))
  for (const p of order) { if (left <= 0) break; p.f++; left-- }
  return Object.fromEntries(parts.map(p => [p.id, p.f]))
}

/** Each person's part in cents of the expense's own currency, or null when the split does not add up. */
export function nativeShares(e: Pick<SplitExpense, 'amount' | 'split'>): Record<string, number> | null {
  const total = cents(e.amount)
  if (!(total > 0)) return null
  if (e.split.mode === 'equal') {
    const among = [...new Set(e.split.among)]
    return among.length ? allocate(total, Object.fromEntries(among.map(id => [id, 1]))) : null
  }
  const out = Object.fromEntries(Object.entries(e.split.amounts).map(([id, n]) => [id, cents(n)]).filter(([, c]) => c !== 0)) as Record<string, number>
  const vals = Object.values(out)
  return vals.every(c => c > 0) && vals.reduce((a, c) => a + c, 0) === total ? out : null
}

export type RateFrom = 'home' | 'charged' | 'own' | 'cash' | 'reference'
/** The expense's total in home cents and where the rate came from, or null when no rate is known (never 1:1). */
export function homeTotal(e: SplitExpense, trip: Pick<SplitTrip, 'home' | 'cashRates'>): { total: number; rate: number; from: RateFrom } | null {
  if (e.currency === trip.home) return { total: cents(e.amount), rate: 1, from: 'home' }
  if (e.charged && e.charged > 0) return { total: cents(e.charged), rate: e.charged / e.amount, from: 'charged' }
  const pick: [number | undefined, RateFrom][] = [[e.rate, 'own'], [e.method === 'cash' ? trip.cashRates?.[e.currency] : undefined, 'cash'], [e.refRate, 'reference']]
  for (const [rate, from] of pick) if (rate && rate > 0) return { total: cents(e.amount * rate), rate, from }
  return null
}

/** Each person's part in home cents; null when there is no rate or the split does not add up. */
export function homeShares(e: SplitExpense, trip: Pick<SplitTrip, 'home' | 'cashRates'>): Record<string, number> | null {
  const native = nativeShares(e), t = homeTotal(e, trip)
  return native && t ? allocate(t.total, native) : null
}

export const paymentHome = (p: SplitPayment, home: string): number | null => (p.currency === home ? cents(p.amount) : p.rate && p.rate > 0 ? cents(p.amount * p.rate) : null)

export const tripsOf = (s: Splits) => Object.values(s).filter((r): r is SplitTrip => r.kind === 'trip').sort((a, b) => b.createdAt - a.createdAt)
export const expensesOf = (s: Splits, tripId: string) => Object.values(s).filter((r): r is SplitExpense => r.kind === 'expense' && r.tripId === tripId).sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at)
export const paymentsOf = (s: Splits, tripId: string) => Object.values(s).filter((r): r is SplitPayment => r.kind === 'payment' && r.tripId === tripId).sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at)

export interface Part { currency: string; method: Method; native: number; home: number }   // cents
export interface PersonBalance {
  person: SplitPerson
  owed: number          // home cents: their share of everything that has a rate
  paid: number          // home cents they gave back
  balance: number       // owed - paid: positive = they owe you, negative = you owe them
  parts: Part[]         // what the debt is made of, before repayments
  noRate: Record<string, number>   // native cents that could not be converted yet, by currency
}
export interface TripTotals { total: number; mine: number; owed: number; paid: number; outstanding: number; credit: number; people: PersonBalance[]; needRate: SplitExpense[]; broken: SplitExpense[] }

/** Everything the Split page shows for one trip. Amounts are in cents. */
export function tripTotals(s: Splits, trip: SplitTrip): TripTotals {
  const by = new Map<string, PersonBalance>(trip.people.map(p => [p.id, { person: p, owed: 0, paid: 0, balance: 0, parts: [], noRate: {} }]))
  const out: TripTotals = { total: 0, mine: 0, owed: 0, paid: 0, outstanding: 0, credit: 0, people: [], needRate: [], broken: [] }
  for (const e of expensesOf(s, trip.id)) {
    const native = nativeShares(e)
    if (!native) { out.broken.push(e); continue }
    const t = homeTotal(e, trip)
    if (!t) out.needRate.push(e)
    const home = t ? allocate(t.total, native) : null
    if (t) out.total += t.total
    for (const [id, n] of Object.entries(native)) {
      if (id === ME) { out.mine += home?.[id] ?? 0; continue }
      const b = by.get(id)
      if (!b) { if (!out.broken.includes(e)) out.broken.push(e); continue }
      if (!home) { b.noRate[e.currency] = (b.noRate[e.currency] ?? 0) + n; continue }
      const h = home[id] ?? 0
      b.owed += h
      const part = b.parts.find(p => p.currency === e.currency && p.method === e.method)
      if (part) { part.native += n; part.home += h } else b.parts.push({ currency: e.currency, method: e.method, native: n, home: h })
    }
  }
  for (const p of paymentsOf(s, trip.id)) { const b = by.get(p.personId); if (b) b.paid += paymentHome(p, trip.home) ?? 0 }
  for (const b of by.values()) {
    b.balance = b.owed - b.paid
    out.owed += b.owed; out.paid += b.paid
    if (b.balance > 0) out.outstanding += b.balance; else out.credit -= b.balance
  }
  out.people = [...by.values()]
  return out
}

/** The average rate behind what a person owes in a currency, so paying back the same foreign cash clears exactly that debt. */
export function personRate(b: PersonBalance, currency: string): number | null {
  const ps = b.parts.filter(p => p.currency === currency)
  const n = ps.reduce((a, p) => a + p.native, 0), h = ps.reduce((a, p) => a + p.home, 0)
  return n > 0 && h > 0 ? h / n : null
}

/** A trip and everything in it, for deleting together. */
export const tripIds = (s: Splits, tripId: string) => Object.values(s).filter(r => r.id === tripId || (r.kind !== 'trip' && r.tripId === tripId)).map(r => r.id)
/** People who appear in an expense or repayment cannot be removed from the trip without losing what they owe. */
export const personInUse = (s: Splits, tripId: string, personId: string) =>
  expensesOf(s, tripId).some(e => (e.split.mode === 'equal' ? e.split.among.includes(personId) : (e.split.amounts[personId] ?? 0) > 0)) || paymentsOf(s, tripId).some(p => p.personId === personId)

/**
 * What the dashboard should count. Pure and re-derived every time; nothing is written back to the transactions:
 *  - a transaction you split counts at your share
 *  - a split expense with no transaction (cash, a card that is not connected) adds a row for your share
 *  - a deposit linked to a repayment is left out (only the part above the repayment still counts)
 * Rows Splitwise already handles are not touched.
 */
export function applySplits(txns: Txn[], s: Splits | undefined): Txn[] {
  const recs = Object.values(s ?? {})
  if (!recs.length) return txns
  const trips = new Map(recs.filter((r): r is SplitTrip => r.kind === 'trip').map(t => [t.id, t]))
  const have = new Set(txns.map(t => t.id))
  const byTxn = new Map<string, SplitExpense>(), paid = new Map<string, number>()
  const rows: Txn[] = []
  for (const r of recs) {
    if (r.kind === 'payment') { if (r.txnId && trips.has(r.tripId)) paid.set(r.txnId, (paid.get(r.txnId) ?? 0) + cents(r.amount)) }
    if (r.kind !== 'expense') continue
    const trip = trips.get(r.tripId), native = nativeShares(r)
    if (!trip || !native) continue
    if (r.txnId && have.has(r.txnId)) { byTxn.set(r.txnId, r); continue }
    if (r.skipMine || !native[ME]) continue
    const home = homeShares(r, trip)
    rows.push({
      id: `split:${r.id}`, date: r.date, description: r.description, amount: -(home ? home[ME] ?? 0 : native[ME]) / 100, category: r.category,
      source: 'Split', account: r.method === 'cash' ? 'Cash (split)' : 'Card (split)', currency: home ? trip.home : r.currency,
    })
  }
  const out = txns.map(t => {
    if (t.covered) return t
    const back = paid.get(t.id)
    if (back && t.amount > 0) { const rest = cents(t.amount) - back; return rest > 0 ? { ...t, amount: rest / 100 } : { ...t, covered: 'split' } }
    const e = byTxn.get(t.id)
    if (!e || t.amount >= 0) return t
    const mine = nativeShares(e)![ME] ?? 0
    if (!mine) return { ...t, covered: 'split' }
    const home = homeShares(e, trips.get(e.tripId)!)
    return home ? { ...t, amount: -(home[ME] ?? 0) / 100, currency: trips.get(e.tripId)!.home } : { ...t, amount: -mine / 100 }
  })
  return rows.length ? [...out, ...rows].sort((a, b) => b.date.localeCompare(a.date)) : out
}

/* ---- keeping devices in step ---- */

export interface SplitSync { splits: Splits; splitsGone: Record<string, number> }
/** The newest edit of each record wins; only a removal newer than the record drops it. A side that lacks a record never deletes it. */
export function mergeSplits(a: Partial<SplitSync>, b: Partial<SplitSync>): SplitSync {
  const splitsGone: Record<string, number> = { ...(a.splitsGone ?? {}) }
  for (const [k, t] of Object.entries(b.splitsGone ?? {})) splitsGone[k] = Math.max(t, splitsGone[k] ?? 0)
  const splits: Splits = {}
  for (const src of [a.splits ?? {}, b.splits ?? {}]) for (const [k, x] of Object.entries(src)) if (!splits[k] || x.at >= splits[k].at) splits[k] = x
  for (const [k, x] of Object.entries(splits)) { if ((splitsGone[k] ?? 0) >= x.at) delete splits[k]; else delete splitsGone[k] }
  return { splits, splitsGone }
}

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const pos = (x: unknown): x is number => num(x) && x > 0 && x < 1e9
const id = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length < 300 && x !== '__proto__'
const ccy = (x: unknown): x is string => typeof x === 'string' && /^[A-Z]{3}$/.test(x)
const day = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)
const text = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '')

function cleanRec(x: unknown): SplitRec | null {
  if (!isObj(x) || !id(x.id) || !num(x.at)) return null
  if (x.kind === 'trip') {
    if (!ccy(x.home) || !Array.isArray(x.people)) return null
    const people = x.people.filter((p: any) => isObj(p) && id(p.id) && p.id !== ME && text(p.name, 60)).slice(0, 50).map((p: any) => ({ id: p.id, name: text(p.name, 60) }))
    const cashRates = isObj(x.cashRates) ? Object.fromEntries(Object.entries(x.cashRates).filter(([k, v]) => ccy(k) && pos(v)).slice(0, 20)) as Record<string, number> : {}
    return { id: x.id, kind: 'trip', at: x.at, name: text(x.name, 80) || 'Trip', home: x.home, people, createdAt: num(x.createdAt) ? x.createdAt : x.at, ...(Object.keys(cashRates).length ? { cashRates } : {}) }
  }
  if (!id(x.tripId) || !day(x.date) || !pos(x.amount) || !ccy(x.currency)) return null
  const base = { id: x.id, at: x.at, tripId: x.tripId, date: x.date, amount: x.amount, currency: x.currency, ...(id(x.txnId) ? { txnId: x.txnId } : {}), ...(pos(x.rate) ? { rate: x.rate } : {}) }
  if (x.kind === 'payment') return id(x.personId) ? { ...base, kind: 'payment', personId: x.personId, method: x.method === 'cash' || x.method === 'other' ? x.method : 'etransfer' } : null
  if (x.kind !== 'expense' || !isObj(x.split)) return null
  const split: SplitRule | null = x.split.mode === 'equal' && Array.isArray(x.split.among) ? { mode: 'equal', among: x.split.among.filter(id).slice(0, 51) }
    : x.split.mode === 'exact' && isObj(x.split.amounts) ? { mode: 'exact', amounts: Object.fromEntries(Object.entries(x.split.amounts).filter(([k, v]) => id(k) && num(v)).slice(0, 51)) as Record<string, number> } : null
  if (!split) return null
  return { ...base, kind: 'expense', description: text(x.description, 120), method: x.method === 'cash' ? 'cash' : 'card', category: text(x.category, 200) || 'Other', split,
    ...(pos(x.charged) ? { charged: x.charged } : {}), ...(pos(x.refRate) ? { refRate: x.refRate } : {}), ...(x.skipMine === true ? { skipMine: true } : {}) }
}
/** Accepts only well formed records of a sane size (used by the server and when reading local storage). */
export function sanitizeSplits(v: unknown, gone: unknown): SplitSync {
  const splits: Splits = {}
  if (isObj(v)) for (const [k, x] of Object.entries(v).slice(0, 10000)) { const r = cleanRec(x); if (r && r.id === k) splits[k] = r }
  const splitsGone: Record<string, number> = {}
  if (isObj(gone)) for (const [k, t] of Object.entries(gone).slice(0, 10000)) if (id(k) && num(t)) splitsGone[k] = t
  return { splits, splitsGone }
}
