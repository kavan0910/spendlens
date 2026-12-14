import type { Txn } from './types'

/*
 * Duplicate detection. Two transactions are the same purchase when:
 *  1. Exact: same date, same amount (to the cent) and the same description after normalising
 *     case / spacing / punctuation. This catches re-uploads and overlapping statements.
 *     It is counted, not just matched: if you already have 1 coffee and a new file has 2 identical
 *     coffees on that day, only the second one is new.
 *  2. Cross-source: one is from an uploaded file and the other from a connected bank, with the
 *     same amount, dates within 3 days (banks post at different times) and a shared merchant word.
 */

export const norm = (d: string) => d.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const cents = (n: number) => Math.round(n * 100)
export const keyOf = (t: Pick<Txn, 'date' | 'amount' | 'description'>) => `${t.date}|${cents(t.amount)}|${norm(t.description)}`

const isBank = (t: Txn) => t.id.startsWith('bank:')
const words = (d: string) => new Set(norm(d).split(' ').filter(w => w.length >= 4 && !/^\d+$/.test(w)))
function similar(a: string, b: string) {
  const na = norm(a), nb = norm(b)
  if (na && nb && (na.includes(nb) || nb.includes(na))) return true
  const wb = words(b)
  for (const w of words(a)) if (wb.has(w)) return true
  return false
}
const dayDiff = (a: string, b: string) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 864e5

export interface DedupeResult { fresh: Txn[]; duplicates: Txn[] }

/** Splits `incoming` into genuinely new transactions and ones that `existing` already contains. */
export function dedupe(existing: Txn[], incoming: Txn[]): DedupeResult {
  // 1. exact, multiplicity-aware
  const pool = new Map<string, Txn[]>()
  for (const t of existing) { const k = keyOf(t); const b = pool.get(k); if (b) b.push(t); else pool.set(k, [t]) }
  const duplicates: Txn[] = []
  const rest: Txn[] = []
  for (const t of incoming) {
    const bucket = pool.get(keyOf(t))
    if (bucket?.length) { bucket.pop(); duplicates.push(t) } else rest.push(t)
  }

  // 2. cross-source (file vs connected bank), only against existing transactions not already matched above
  const byAmount = new Map<number, Txn[]>()
  for (const b of pool.values()) for (const t of b) { const c = cents(t.amount); const l = byAmount.get(c); if (l) l.push(t); else byAmount.set(c, [t]) }
  const fresh: Txn[] = []
  for (const t of rest) {
    const cands = (byAmount.get(cents(t.amount)) ?? []).filter(e => isBank(e) !== isBank(t) && dayDiff(e.date, t.date) <= 3 && similar(e.description, t.description))
    if (cands.length) {
      const best = cands.reduce((a, b) => (dayDiff(a.date, t.date) <= dayDiff(b.date, t.date) ? a : b))
      byAmount.set(cents(t.amount), byAmount.get(cents(t.amount))!.filter(e => e !== best))   // each existing txn absorbs one duplicate
      duplicates.push(t)
    } else fresh.push(t)
  }

  // new records must never reuse an id that is already stored
  const used = new Set(existing.map(t => t.id))
  return { fresh: fresh.map(t => { let id = t.id; for (let n = 2; used.has(id); n++) id = `${t.id}~${n}`; used.add(id); return id === t.id ? t : { ...t, id } }), duplicates }
}
