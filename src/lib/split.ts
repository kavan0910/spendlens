import type { Txn } from './types.ts'

/*
 * Split: money you paid for other people, and what they still owe you.
 *  - You are the one who paid, except for what a friend paid (`paidBy`): a record that counts nowhere, unless part of it was for you (`forMe`), which comes off what they owe. Each expense is divided between you ("me") and the people on the trip.
 *  - Debts are kept in the trip's home currency (what friends pay you back in). Every foreign expense keeps its OWN rate,
 *    so a debt never drifts when the exchange rate moves. In order: what your card really charged, a rate you typed,
 *    the trip's cash rate (cash only), the reference rate saved on the day of the expense. No rate = not converted, and said so.
 *  - All sums are done in whole cents. Shares always add up exactly to the total; a leftover cent is yours, not a friend's.
 *  - Your spending counts only your share (see applySplits), and a repayment is neither income nor a refund.
 */
export const ME = 'me'
export type Method = 'card' | 'cash'
export interface SplitPerson { id: string; name: string; email?: string; phone?: string }
/** You, as friends see you in a request: the name to sign with and the email they send the e-Transfer to. One record, id "profile". */
export interface SplitProfile { id: string; kind: 'profile'; at: number; name: string; payTo: string }
export const PROFILE = 'profile'
export type Asked = { at: number; via: 'email' | 'message'; amount: number }   // the last time you asked someone to pay, and for how much (home cents)
export interface SplitTrip { id: string; kind: 'trip'; at: number; name: string; home: string; people: SplitPerson[]; cashRates?: Record<string, number>; createdAt: number
  asked?: Record<string, Asked> }
/** A group you travel or eat out with often. Starting a trip from it copies the people, keeping their ids. */
export interface SplitGroup { id: string; kind: 'group'; at: number; name: string; people: SplitPerson[] }
/** One line of a bill: `price` is the whole line before tax, `who` shares it equally, `untaxed` lines carry no tax (many groceries). */
export interface SplitItem { name: string; price: number; who: string[]; untaxed?: boolean }
export type SplitRule = { mode: 'equal'; among: string[] } | { mode: 'exact'; amounts: Record<string, number> }   // exact: in the expense's currency
  | { mode: 'items'; items: SplitItem[]; tax: number; extra?: number }   // extra: tip and fees minus discounts, spread over every item by price
export interface SplitExpense {
  id: string; kind: 'expense'; at: number; tripId: string; date: string; description: string
  amount: number            // positive, in `currency`
  currency: string; method: Method; category: string; split: SplitRule
  txnId?: string            // the bank or hand-added transaction this came from (its details are copied here, so the debt outlives it)
  charged?: number          // what your card really took, in the home currency
  rate?: number             // a rate you typed: home currency per 1 unit
  refRate?: number          // reference rate on the day of the expense, saved once
  hasImage?: boolean        // the bill photo is stored under billKey(id)
  skipMine?: boolean        // do not count your share as spending (for example the cash withdrawal already counts); with `cash` set, only the cash part is left out
  cash?: number             // the part of `amount` paid in cash when a card paid the rest (method is then 'card'; `charged` and `txnId` are about the card part)
  paidBy?: string           // a friend paid this one: kept as a record, never counted anywhere or sent to anyone
  forMe?: number            // with paidBy: your part of it, in `currency`. It comes off what that friend owes you and counts as your spending
}
export interface SplitPayment { id: string; kind: 'payment'; at: number; tripId: string; personId: string; date: string; amount: number; currency: string; method: 'etransfer' | 'cash' | 'other'; rate?: number; txnId?: string
  auto?: boolean }   // recorded by itself from an e-Transfer that arrived
export type SplitRec = SplitTrip | SplitExpense | SplitPayment | SplitGroup | SplitProfile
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

/** Same as allocate, for a total that can be negative (a discount). */
const spread = (total: number, weights: Record<string, number>) => (total < 0 ? Object.fromEntries(Object.entries(allocate(-total, weights)).map(([k, v]) => [k, -v])) : allocate(total, weights)) as Record<string, number>

export interface ItemLine { index: number; name: string; before: number; tax: number; extra: number; after: number; sharedBy: number }   // cents
export interface PersonBill { before: number; tax: number; extra: number; after: number; lines: ItemLine[] }
export interface ItemBill { before: number; tax: number; extra: number; after: number; items: Omit<ItemLine, 'sharedBy'>[]; people: Record<string, PersonBill>; unassigned: number[]; problem: 'empty' | 'no-taxed-item' | 'negative' | null }
/**
 * Works a bill out item by item, in cents. Tax is spread over the taxed items by price, tip and discounts over every item,
 * and each item (with its own tax) is then shared by the people on it. So every person's parts add up to the bill exactly.
 */
export function itemBill(rule: Extract<SplitRule, { mode: 'items' }>): ItemBill {
  const price = rule.items.map(i => cents(i.price)), tax = cents(rule.tax), extra = cents(rule.extra ?? 0)
  const by = (ok: (i: number) => boolean) => Object.fromEntries(price.map((c, i) => [String(i), ok(i) ? Math.max(0, c) : 0]))
  const taxOf = spread(tax, by(i => !rule.items[i].untaxed)), extraOf = spread(extra, by(() => true))
  const items = rule.items.map((it, i) => { const t = taxOf[i] ?? 0, x = extraOf[i] ?? 0; return { index: i, name: it.name, before: price[i], tax: t, extra: x, after: price[i] + t + x } })
  const people: Record<string, PersonBill> = {}, unassigned: number[] = []
  rule.items.forEach((it, i) => {
    const who = [...new Set(it.who)]
    if (!who.length) { if (price[i]) unassigned.push(i); return }
    const w = Object.fromEntries(who.map(p => [p, 1]))
    const [b, t, x] = [price[i], items[i].tax, items[i].extra].map(c => spread(c, w))
    for (const p of who) {
      const l: ItemLine = { index: i, name: it.name, before: b[p] ?? 0, tax: t[p] ?? 0, extra: x[p] ?? 0, after: (b[p] ?? 0) + (t[p] ?? 0) + (x[p] ?? 0), sharedBy: who.length }
      const o = (people[p] ??= { before: 0, tax: 0, extra: 0, after: 0, lines: [] })
      o.before += l.before; o.tax += l.tax; o.extra += l.extra; o.after += l.after; o.lines.push(l)
    }
  })
  const before = price.reduce((a, c) => a + c, 0), sum = (k: 'tax' | 'extra') => items.reduce((a, i) => a + i[k], 0)
  const problem = !(before > 0) ? 'empty' : tax < 0 || Object.values(people).some(p => p.after < 0) ? 'negative' : sum('tax') !== tax ? 'no-taxed-item' : null
  return { before, tax, extra, after: before + tax + extra, items, people, unassigned, problem }
}
/** Where the photo of an expense's bill is stored (same key as its dashboard row). */
export const billKey = (expenseId: string) => `split:${expenseId}`

/** Each person's part in cents of the expense's own currency, or null when the split does not add up. */
export function nativeShares(e: Pick<SplitExpense, 'amount' | 'split'>): Record<string, number> | null {
  const total = cents(e.amount)
  if (!(total > 0)) return null
  if (e.split.mode === 'equal') {
    const among = [...new Set(e.split.among)]
    return among.length ? allocate(total, Object.fromEntries(among.map(id => [id, 1]))) : null
  }
  if (e.split.mode === 'items') {
    const b = itemBill(e.split)
    return !b.problem && !b.unassigned.length && b.after === total ? Object.fromEntries(Object.entries(b.people).filter(([, p]) => p.after > 0).map(([id, p]) => [id, p.after])) : null
  }
  const out = Object.fromEntries(Object.entries(e.split.amounts).map(([id, n]) => [id, cents(n)]).filter(([, c]) => c !== 0)) as Record<string, number>
  const vals = Object.values(out)
  return vals.every(c => c > 0) && vals.reduce((a, c) => a + c, 0) === total ? out : null
}

/** The cash part in cents of the expense's own currency: all of it, none of it, or what you said when you paid both ways. */
export const cashCents = (e: Pick<SplitExpense, 'amount' | 'method' | 'cash'>) => (e.method === 'cash' ? cents(e.amount) : Math.min(cents(e.amount), cents(e.cash ?? 0)))

export type RateFrom = 'home' | 'charged' | 'own' | 'cash' | 'reference'
/**
 * The expense's total in home cents and where the rate came from, or null when no rate is known (never 1:1).
 * Paid both ways, the card part and the cash part each keep their own rate. `cash` is the cash part in home cents.
 */
export function homeTotal(e: SplitExpense, trip: Pick<SplitTrip, 'home' | 'cashRates'>): { total: number; cash: number; rate: number; from: RateFrom } | null {
  const all = cents(e.amount), byCash = cashCents(e), byCard = all - byCash
  if (e.currency === trip.home) return { total: all, cash: byCash, rate: 1, from: 'home' }
  const charged = e.charged && e.charged > 0 ? cents(e.charged) : 0
  if (charged && !byCard) return { total: charged, cash: charged, rate: charged / all, from: 'charged' }
  const find = (...list: [number | undefined, RateFrom][]) => list.find(([rate]) => rate && rate > 0) as [number, RateFrom] | undefined
  const card = charged ? [charged / byCard, 'charged'] as [number, RateFrom] : find([e.rate, 'own'], [e.refRate, 'reference'])
  const cash = find([e.rate, 'own'], [trip.cashRates?.[e.currency], 'cash'], [e.refRate, 'reference'], [charged ? charged / byCard : undefined, 'charged'])
  if ((byCard && !card) || (byCash && !cash)) return null
  const c = byCash ? Math.round(byCash * cash![0]) : 0, total = c + (charged || (byCard ? Math.round(byCard * card![0]) : 0))
  return { total, cash: c, rate: total / all, from: byCard ? card![1] : cash![1] }
}

/** Your part of what a friend paid, in home cents; null when there is none or no rate is known. */
export function coveredHome(e: SplitExpense, trip: Pick<SplitTrip, 'home' | 'cashRates'>): number | null {
  const t = e.paidBy && e.forMe ? homeTotal(e, trip) : null
  return t ? Math.round(t.total * Math.min(1, cents(e.forMe!) / cents(e.amount))) : null
}
/** What one friend paid for you, oldest first. */
export const coveredBy = (s: Splits, tripId: string, id: string): SplitExpense[] => expensesOf(s, tripId).reverse().filter(e => e.paidBy === id && !!e.forMe)

/** Each person's part in home cents; null when there is no rate or the split does not add up. */
export function homeShares(e: SplitExpense, trip: Pick<SplitTrip, 'home' | 'cashRates'>): Record<string, number> | null {
  const native = nativeShares(e), t = homeTotal(e, trip)
  return native && t ? allocate(t.total, native) : null
}

export const paymentHome = (p: SplitPayment, home: string): number | null => (p.currency === home ? cents(p.amount) : p.rate && p.rate > 0 ? cents(p.amount * p.rate) : null)

export const tripsOf = (s: Splits) => Object.values(s).filter((r): r is SplitTrip => r.kind === 'trip').sort((a, b) => b.createdAt - a.createdAt)
export const profileOf = (s: Splits) => { const p = s[PROFILE]; return p?.kind === 'profile' ? p : undefined }
export const groupsOf = (s: Splits) => Object.values(s).filter((r): r is SplitGroup => r.kind === 'group').sort((a, b) => a.name.localeCompare(b.name))
/** Who an expense is divided between. */
export const sharers = (r: SplitRule): string[] => (r.mode === 'equal' ? r.among : r.mode === 'exact' ? Object.keys(r.amounts).filter(k => r.amounts[k] > 0) : [...new Set(r.items.flatMap(i => i.who))])
export const expensesOf = (s: Splits, tripId: string) => Object.values(s).filter((r): r is SplitExpense => r.kind === 'expense' && r.tripId === tripId).sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at)
export const paymentsOf = (s: Splits, tripId: string) => Object.values(s).filter((r): r is SplitPayment => r.kind === 'payment' && r.tripId === tripId).sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at)

export interface Part { currency: string; method: Method; native: number; home: number }   // cents
export interface PersonBalance {
  person: SplitPerson
  owed: number          // home cents: their share of everything that has a rate
  paid: number          // home cents they gave back
  covered: number       // home cents they paid for you
  balance: number       // owed - paid - covered: positive = they owe you, negative = you owe them
  parts: Part[]         // what the debt is made of, before repayments
  noRate: Record<string, number>   // native cents that could not be converted yet, by currency
}
export interface TripTotals { total: number; mine: number; owed: number; paid: number; outstanding: number; credit: number; people: PersonBalance[]; needRate: SplitExpense[]; broken: SplitExpense[] }

/** Everything the Split page shows for one trip. Amounts are in cents. */
export function tripTotals(s: Splits, trip: SplitTrip): TripTotals {
  const by = new Map<string, PersonBalance>(trip.people.map(p => [p.id, { person: p, owed: 0, paid: 0, covered: 0, balance: 0, parts: [], noRate: {} }]))
  const out: TripTotals = { total: 0, mine: 0, owed: 0, paid: 0, outstanding: 0, credit: 0, people: [], needRate: [], broken: [] }
  for (const e of expensesOf(s, trip.id)) {
    if (e.paidBy) {
      const c = coveredHome(e, trip), b = by.get(e.paidBy)
      if (c !== null && b) b.covered += c; else if (e.forMe && c === null) out.needRate.push(e)
      continue
    }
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
      const nc = Math.round(n * cashCents(e) / cents(e.amount)), hc = Math.round(h * t!.cash / t!.total)
      for (const [method, pn, ph] of [['card', n - nc, h - hc], ['cash', nc, hc]] as const) {
        if (!pn && !ph) continue
        const part = b.parts.find(p => p.currency === e.currency && p.method === method)
        if (part) { part.native += pn; part.home += ph } else b.parts.push({ currency: e.currency, method, native: pn, home: ph })
      }
    }
  }
  for (const p of paymentsOf(s, trip.id)) { const b = by.get(p.personId); if (b) b.paid += paymentHome(p, trip.home) ?? 0 }
  for (const b of by.values()) {
    b.balance = b.owed - b.paid - b.covered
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

const words = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z]+/).filter(Boolean)
/** Every word of your friend's name is in the sender's ("Ana" or "Ana L" matches "ANA MARIA LOPEZ"). */
const sameName = (friend: string, sender: string[]) => { const w = words(friend); return !!w.length && w.every(a => sender.some(b => b === a || (a.length === 1 && b[0] === a))) }

export interface Incoming { payment: SplitPayment; sender: string; named: boolean; linked?: boolean }   // linked: a repayment you had already written down
/**
 * e-Transfers that arrived and look like a friend paying you back.
 *  - auto: the sender's name matches exactly one friend, and the amount is exactly what they owe (or what you last asked for). Safe to record.
 *    A repayment you already wrote down yourself is linked to its deposit instead of being counted again.
 *  - ask: the name matches but the amount does not, or the amount matches but not the name. You decide.
 * An automatic record is dated with its transfer, so anything you do to it on any device wins. Its id comes from the transaction, so two devices can never record it twice, and one you deleted or dismissed stays gone.
 */
export function incoming(s: Splits, gone: Record<string, number>, txns: Txn[]): { auto: Incoming[]; ask: Incoming[] } {
  const out = { auto: [] as Incoming[], ask: [] as Incoming[] }
  const payments = Object.values(s).filter((r): r is SplitPayment => r.kind === 'payment')
  const linked = new Set(payments.flatMap(p => (p.txnId ? [p.txnId] : [])))
  const loose = payments.flatMap(p => { const trip = s[p.tripId]; return !p.txnId && p.method !== 'cash' && trip?.kind === 'trip' ? [{ p, home: trip.home, name: trip.people.find(x => x.id === p.personId)?.name ?? '' }] : [] })
  const open = tripsOf(s).flatMap(trip => {
    const since = (id: string) => expensesOf(s, trip.id).filter(e => !e.paidBy && sharers(e.split).includes(id)).map(e => e.date).sort()[0]
    return tripTotals(s, trip).people.filter(b => b.balance > 0).map(b => ({ trip, b, since: since(b.person.id) ?? '9999' }))
  })
  if (!open.length && !loose.length) return out
  for (const t of txns) {
    const id = `payment-auto:${t.id}`
    if (!(t.amount > 0) || t.pending || t.covered || !t.id.startsWith('bank:') || linked.has(t.id) || s[id] || gone[id] || !/e-?transfer/i.test(t.description)) continue
    const sender = /\bfrom\s+(.+)$/i.exec(t.description)?.[1].trim() ?? '', from = words(sender), got = cents(t.amount)
    const mine = loose.filter(({ p, home, name }) => p.currency === (t.currency || home) && cents(p.amount) === got && Math.abs(Date.parse(p.date) - Date.parse(t.date)) <= 7 * 864e5 && (!from.length || sameName(name, from)))
    if (mine.length) {
      // just after your own edit, so any later change or deletion of yours still wins
      if (mine.length === 1) out.auto.push({ payment: { ...mine[0].p, at: mine[0].p.at + 1, txnId: t.id }, sender, named: true, linked: true })
      continue
    }
    const all = open.filter(o => t.date >= o.since && (t.currency || o.trip.home) === o.trip.home)
      .map(o => ({ ...o, named: sameName(o.b.person.name, from), exact: got === o.b.balance || (!o.b.paid && got === o.trip.asked?.[o.b.person.id]?.amount) }))
    const named = all.filter(o => o.named), sure = named.filter(o => o.exact)
    const make = (o: typeof all[number], auto: boolean): Incoming => ({ sender, named: o.named,
      payment: { id, kind: 'payment', at: auto ? Date.parse(t.date) : 0, tripId: o.trip.id, personId: o.b.person.id, date: t.date, amount: t.amount, currency: o.trip.home, method: 'etransfer', txnId: t.id, ...(auto ? { auto: true } : {}) } })
    if (sure.length === 1 && new Set(named.map(o => o.b.person.id)).size === 1) out.auto.push(make(sure[0], true))
    else out.ask.push(...(named.length ? named : all.filter(o => o.exact)).map(o => make(o, false)))
  }
  return out
}

/** A trip and everything in it, for deleting together. */
export const tripIds = (s: Splits, tripId: string) => Object.values(s).filter(r => r.id === tripId || ('tripId' in r && r.tripId === tripId)).map(r => r.id)
/** People who appear in an expense or repayment cannot be removed from the trip without losing what they owe. */
export const personInUse = (s: Splits, tripId: string, personId: string) =>
  expensesOf(s, tripId).some(e => e.paidBy === personId || sharers(e.split).includes(personId)) || paymentsOf(s, tripId).some(p => p.personId === personId)

/** My own share in cents, card and cash apart; in the expense's currency while there is no rate. */
function mineOf(e: SplitExpense, trip: SplitTrip) {
  const home = homeShares(e, trip), t = homeTotal(e, trip), mine = (home ?? nativeShares(e))?.[ME] ?? 0
  const cash = Math.round(mine * (home && t ? t.cash / t.total : cashCents(e) / cents(e.amount)))
  return { card: mine - cash, cash, currency: home ? trip.home : e.currency }
}

/**
 * What the dashboard should count. Pure and re-derived every time; nothing is written back to the transactions:
 *  - a transaction you split counts at your share
 *  - a split expense with no transaction (cash, a card that is not connected) adds a row for your share
 *  - one paid partly in cash is counted in two rows: the card part on its transaction, the cash part on its own
 *  - what a friend paid is only a record and changes nothing, except the part that was for you: that is your spending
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
    if (r.paidBy) {
      const c = trip && r.forMe ? coveredHome(r, trip) ?? cents(r.forMe) : 0
      if (c) rows.push({ id: `split:${r.id}`, date: r.date, description: r.description, amount: -c / 100, category: r.category, source: 'Split', account: 'Paid by a friend (split)', currency: coveredHome(r, trip!) === null ? r.currency : trip!.home })
      continue
    }
    if (!trip || !native) continue
    const linked = !!r.txnId && have.has(r.txnId)
    if (linked) byTxn.set(r.txnId!, r)
    const m = mineOf(r, trip)
    // the transaction already holds the card part; "do not count it" is about the cash part, or about all of it when it was paid one way
    const card = linked || (r.skipMine && !r.cash) ? 0 : m.card, amount = card + (r.skipMine ? 0 : m.cash)
    if (!amount) continue
    rows.push({
      id: `split:${r.id}`, date: r.date, description: r.description, amount: -amount / 100, category: r.category,
      source: 'Split', account: card ? 'Card (split)' : 'Cash (split)', currency: m.currency,
    })
  }
  const out = txns.map(t => {
    if (t.covered) return t
    const back = paid.get(t.id)
    if (back && t.amount > 0) { const rest = cents(t.amount) - back; return rest > 0 ? { ...t, amount: rest / 100 } : { ...t, covered: 'split' } }
    const e = byTxn.get(t.id)
    if (!e || t.amount >= 0) return t
    const m = mineOf(e, trips.get(e.tripId)!)
    // banks often label a prepaid card's purchases as transfers, which would drop your share from your spending
    return m.card ? { ...t, amount: -m.card / 100, currency: m.currency, ...(t.category === 'Transfers' ? { category: e.category } : {}) } : { ...t, covered: 'split' }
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
/** One plain address: no spaces, lists or header tricks. */
export const isEmail = (x: unknown): x is string => typeof x === 'string' && x.length <= 254 && /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/.test(x)
export const isPhone = (x: unknown): x is string => typeof x === 'string' && x.length <= 30 && /^\+?[\d\s().-]+$/.test(x) && x.replace(/\D/g, '').length >= 7
const text = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '')

function cleanRec(x: unknown): SplitRec | null {
  if (!isObj(x) || !id(x.id) || !num(x.at)) return null
  if (x.kind === 'profile') return x.id === PROFILE ? { id: PROFILE, kind: 'profile', at: x.at, name: text(x.name, 60), payTo: isEmail(x.payTo) ? x.payTo : '' } : null
  if (x.kind === 'trip' || x.kind === 'group') {
    if (!Array.isArray(x.people)) return null
    const people = x.people.filter((p: any) => isObj(p) && id(p.id) && p.id !== ME && text(p.name, 60)).slice(0, 50).map((p: any) => ({ id: p.id, name: text(p.name, 60), ...(isEmail(p.email) ? { email: p.email } : {}), ...(isPhone(p.phone) ? { phone: p.phone } : {}) }))
    if (x.kind === 'group') return { id: x.id, kind: 'group', at: x.at, name: text(x.name, 80) || 'Group', people }
    if (!ccy(x.home)) return null
    const cashRates = isObj(x.cashRates) ? Object.fromEntries(Object.entries(x.cashRates).filter(([k, v]) => ccy(k) && pos(v)).slice(0, 20)) as Record<string, number> : {}
    return { id: x.id, kind: 'trip', at: x.at, name: text(x.name, 80) || 'Trip', home: x.home, people, createdAt: num(x.createdAt) ? x.createdAt : x.at, ...(Object.keys(cashRates).length ? { cashRates } : {}),
      ...(isObj(x.asked) ? { asked: Object.fromEntries(Object.entries(x.asked).filter(([k, a]) => id(k) && isObj(a) && num(a.at) && num(a.amount)).slice(0, 50).map(([k, a]) => [k, { at: a.at, via: a.via === 'email' ? 'email' : 'message', amount: a.amount }])) } : {}) }
  }
  if (!id(x.tripId) || !day(x.date) || !pos(x.amount) || !ccy(x.currency)) return null
  const base = { id: x.id, at: x.at, tripId: x.tripId, date: x.date, amount: x.amount, currency: x.currency, ...(id(x.txnId) ? { txnId: x.txnId } : {}), ...(pos(x.rate) ? { rate: x.rate } : {}) }
  if (x.kind === 'payment') return id(x.personId) ? { ...base, kind: 'payment', personId: x.personId, method: x.method === 'cash' || x.method === 'other' ? x.method : 'etransfer', ...(x.auto === true ? { auto: true } : {}) } : null
  if (x.kind !== 'expense' || !isObj(x.split)) return null
  const split: SplitRule | null = x.split.mode === 'equal' && Array.isArray(x.split.among) ? { mode: 'equal', among: x.split.among.filter(id).slice(0, 51) }
    : x.split.mode === 'exact' && isObj(x.split.amounts) ? { mode: 'exact', amounts: Object.fromEntries(Object.entries(x.split.amounts).filter(([k, v]) => id(k) && num(v)).slice(0, 51)) as Record<string, number> }
    : x.split.mode === 'items' && Array.isArray(x.split.items) && num(x.split.tax) ? { mode: 'items', tax: x.split.tax, ...(num(x.split.extra) && x.split.extra ? { extra: x.split.extra } : {}),
      items: x.split.items.filter((i: unknown) => isObj(i) && num(i.price) && Array.isArray(i.who)).slice(0, 300).map((i: any) => ({ name: text(i.name, 200), price: i.price, who: i.who.filter(id).slice(0, 51), ...(i.untaxed === true ? { untaxed: true } : {}) })) } : null
  if (!split) return null
  return { ...base, kind: 'expense', description: text(x.description, 120), method: x.method === 'cash' ? 'cash' : 'card', category: text(x.category, 200) || 'Other', split,
    ...(pos(x.charged) ? { charged: x.charged } : {}), ...(pos(x.refRate) ? { refRate: x.refRate } : {}), ...(x.hasImage === true ? { hasImage: true } : {}), ...(x.skipMine === true ? { skipMine: true } : {}),
    ...(pos(x.cash) && x.cash < x.amount && x.method !== 'cash' ? { cash: x.cash } : {}), ...(id(x.paidBy) ? { paidBy: x.paidBy, ...(pos(x.forMe) ? { forMe: Math.min(x.forMe, x.amount) } : {}) } : {}) }
}
/** Accepts only well formed records of a sane size (used by the server and when reading local storage). */
export function sanitizeSplits(v: unknown, gone: unknown): SplitSync {
  const splits: Splits = {}
  if (isObj(v)) for (const [k, x] of Object.entries(v).slice(0, 10000)) { const r = cleanRec(x); if (r && r.id === k) splits[k] = r }
  const splitsGone: Record<string, number> = {}
  if (isObj(gone)) for (const [k, t] of Object.entries(gone).slice(0, 10000)) if (id(k) && num(t)) splitsGone[k] = t
  return { splits, splitsGone }
}
