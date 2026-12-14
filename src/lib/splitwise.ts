import Papa from 'papaparse'
import { categorize, merchantOf } from './categorize'
import { norm } from './dedupe'
import type { Txn } from './types'

/*
 * Splitwise counts what you consumed (your share), not what left your account.
 *  - An expense you paid for the group already shows up in your bank at its full price: that bank row is marked
 *    "covered" (left out of every total) and a Splitwise row for just your share replaces it.
 *  - An expense somebody else paid has no bank row at all: your share is added as spending.
 *  - A settle-up moves money between you and a friend: it is a transfer, and the bank row for it is covered too.
 *  A paid expense with no matching bank row (cash, another app) still counts at your share.
 */

export interface SwRecord {
  id: number | string; date: string; description: string; cost: number; currency: string | null; category: string | null
  payment: boolean; groupId: number | null; paid: number; owed: number
}
export interface SwStatus {
  connected: boolean; name?: string; currency?: string | null; lastSync?: number | null
  status?: 'ok' | 'unauthorized' | 'error'; error?: string | null; count?: number
}
export interface SwPayload extends SwStatus { records?: SwRecord[] }

const CATEGORY_MAP: [RegExp, string][] = [
  [/grocer|supermarket/i, 'Groceries'],
  [/dining|restaurant|food and drink|coffee|takeout|\bbars?\b|liquor/i, 'Dining'],
  [/rent|mortgage|maintenance|\bhome\b|furniture|household|cleaning|lawn|garden|pool|moving/i, 'Housing'],
  [/electric|heat|gas\/|water|trash|tv\/phone|internet|utilit/i, 'Utilities'],
  [/taxi|bus|train|parking|gas\/fuel|fuel|\bcar\b|bicycle|transport/i, 'Transport'],
  [/hotel|plane|flight|travel|vacation/i, 'Travel'],
  [/movie|music|game|sport|entertainment|party|concert/i, 'Entertainment'],
  [/medical|health|insurance|dental|pharmacy/i, 'Health'],
  [/education|school|tuition|\bbooks?\b/i, 'Education'],
  [/clothing|electronic|gift|pet|shopping|services/i, 'Shopping'],
  [/tax|fee/i, 'Fees & Charges'],
]
/** Splitwise's own category (its sub-category name, e.g. "Dining out") mapped to a SpendLens one; the description decides when it says nothing useful. */
export function swCategory(name: string | null, description: string, amount: number): string {
  for (const [re, cat] of CATEGORY_MAP) if (name && re.test(name)) return cat
  return categorize(description, amount)
}

const dayDiff = (a: string, b: string) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 864e5
const sharesWord = (a: string, b: string) => { const wb = new Set(norm(b).split(' ').filter(w => w.length >= 4)); return norm(a).split(' ').some(w => w.length >= 4 && wb.has(w)) }
const MAX_DAYS = 5

/** The best unused bank row for an amount: close in date, exact in amount (settle-ups must be exact; paid expenses tolerate a small tip or rounding gap). */
function findBank(pool: Txn[], target: number, date: string, desc: string, currency: string | null, exact: boolean): Txn | null {
  const tol = exact ? 0.005 : Math.max(0.5, Math.abs(target) * 0.01)
  let best: Txn | null = null, bestScore = Infinity
  for (const t of pool) {
    if (t.covered || (currency && t.currency && t.currency !== currency)) continue
    const dd = dayDiff(t.date, date), da = Math.abs(t.amount - target)
    if (dd > MAX_DAYS || da > tol) continue
    const score = dd + da * 10 - (sharesWord(t.description, desc) ? 2 : 0)
    if (score < bestScore) { best = t; bestScore = score }
  }
  return best
}

export interface SwStats { rows: number; covered: number; unmatchedPaid: number }

/**
 * Re-derives every Splitwise row and every "covered" flag from scratch, so removing Splitwise, deleting an expense or a bank
 * row that posts later always leaves the numbers right. Categories you picked by hand on a Splitwise row are kept.
 */
export function reconcileSplitwise(txns: Txn[], sw: SwPayload | null | undefined, rules: Record<string, string> = {}): { txns: Txn[]; stats: SwStats } {
  const prev = new Map(txns.filter(t => t.id.startsWith('sw:')).map(t => [t.id, t]))
  const base: Txn[] = txns.filter(t => !t.id.startsWith('sw:')).map(t => (t.covered ? { ...t, covered: undefined } : t))
  const stats: SwStats = { rows: 0, covered: 0, unmatchedPaid: 0 }
  if (!sw?.connected || !sw.records?.length) return { txns: base, stats }

  const bankRows = base.filter(t => t.id.startsWith('bank:'))
  const out = new Map(base.map(t => [t.id, t]))
  const rows: Txn[] = []
  const cover = (b: Txn, id: string) => { const c = { ...b, covered: id }; out.set(b.id, c); bankRows[bankRows.indexOf(b)] = c; stats.covered++ }

  for (const r of [...sw.records].sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)))) {
    const id = `sw:${r.id}`
    const settle = r.payment
    const target = settle ? (r.paid > 0 ? -r.paid : r.owed) : -r.paid
    let amount = settle ? target : -r.owed
    if (r.paid > 0 || settle) {
      const hit = findBank(bankRows, target, r.date, r.description, r.currency, settle)
      if (hit) cover(hit, id)
      else if (!settle) stats.unmatchedPaid++
    }
    if (!amount) continue                                   // you fronted the whole thing for others: nothing of it was yours
    const old = prev.get(id)
    let category = settle ? 'Transfers' : (rules[merchantOf(r.description)] ?? swCategory(r.category, r.description, amount))
    if (old?.manual) category = old.category
    rows.push({
      id, date: r.date, description: settle ? 'Splitwise settle-up' : r.description, amount, category,
      source: 'Splitwise', account: 'Splitwise', accountId: 'splitwise', currency: r.currency, ...(old?.manual ? { manual: true } : {}),
      ...(!settle && r.paid > 0 ? { swPaid: true } : {}),
    })
  }
  stats.rows = rows.length
  return { txns: [...out.values(), ...rows].sort((a, b) => b.date.localeCompare(a.date)), stats }
}

/** Counts for the Accounts drawer, read back from the merged list so it always matches what the dashboard uses. */
export function swStats(txns: Txn[]): SwStats {
  const rows = txns.filter(t => t.id.startsWith('sw:'))
  const covered = txns.filter(t => t.covered).length
  const paidIds = new Set(txns.filter(t => t.covered).map(t => t.covered))
  return { rows: rows.length, covered, unmatchedPaid: rows.filter(t => t.swPaid && !paidIds.has(t.id)).length }
}

/* ---- Splitwise CSV export (works on the free plan; the API needs Splitwise Pro) ---- */

/** What one export file holds: the people it lists and each expense's net balance per person (paid minus owed). */
export interface SwCsvFile { name: string; people: string[]; rows: SwCsvRow[]; skipped: number }
export interface SwCsvRow { date: string; description: string; category: string; cost: number; currency: string; net: Record<string, number> }
/** What is kept after you say who you are: your side of every expense. */
export interface SwCsv { name: string; importedAt: number; files: number; records: SwRecord[] }

const cleanNum = (v: unknown) => { const n = Number(String(v ?? '').replace(/[\s,$€£]/g, '')); return Number.isFinite(n) ? n : NaN }

/** Parses one Splitwise export: Date, Description, Category, Cost, Currency, then one balance column per person. */
export function parseSplitwiseCsv(text: string, fileName = 'splitwise.csv'): SwCsvFile {
  const data = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { skipEmptyLines: true }).data
  const header = (data[0] ?? []).map(h => String(h).trim())
  const col = (n: string) => header.findIndex(h => h.toLowerCase() === n)
  const [iDate, iDesc, iCat, iCost, iCur] = ['date', 'description', 'category', 'cost', 'currency'].map(col)
  if (iDate < 0 || iDesc < 0 || iCost < 0 || iCur < 0) throw new Error('This does not look like a Splitwise export (expected Date, Description, Category, Cost and Currency columns).')
  const personCols = header.map((h, i) => ({ h, i })).filter(c => c.i > iCur && c.h)
  if (!personCols.length) throw new Error('No people columns found in this Splitwise export.')
  const rows: SwCsvRow[] = []
  let skipped = 0
  for (const r of data.slice(1)) {
    const desc = String(r[iDesc] ?? '').trim(), date = String(r[iDate] ?? '').trim().slice(0, 10)
    if (/^total balance$/i.test(desc) || (!desc && !date)) continue                 // the footer row
    const cost = cleanNum(r[iCost])
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(cost)) { skipped++; continue }
    const net: Record<string, number> = {}
    for (const c of personCols) { const n = cleanNum(r[c.i]); net[c.h] = Number.isFinite(n) ? n : 0 }
    rows.push({ date, description: desc, category: iCat >= 0 ? String(r[iCat] ?? '').trim() : '', cost, currency: String(r[iCur] ?? '').trim().toUpperCase(), net })
  }
  return { name: fileName, people: personCols.map(c => c.h), rows, skipped }
}

/** People who appear in every file: the only candidates for "you". */
export const commonPeople = (files: SwCsvFile[]) => (files[0]?.people ?? []).filter(p => files.every(f => f.people.includes(p)))

const hash = (t: string) => { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0; return h.toString(36) }

/**
 * Your side of each expense. The export shows only each person's net balance (paid minus owed), so with a positive balance
 * we take it that you paid the whole cost and owe the rest; with a negative one someone else paid and you owe that much.
 * A zero balance means you were not part of it. Ids come from the row itself, so importing again keeps categories you changed.
 */
export function recordsFromCsv(files: SwCsvFile[], me: string): SwRecord[] {
  const seen = new Map<string, number>()
  const out: SwRecord[] = []
  for (const f of files) for (const r of f.rows) {
    const net = r.net[me] ?? 0
    if (!net || r.cost <= 0) continue
    const payment = /^payment$/i.test(r.category) || /^payment$/i.test(r.description)
    const paid = net > 0 ? (payment ? net : r.cost) : 0
    const owed = payment ? (net < 0 ? -net : 0) : net > 0 ? Math.max(0, r.cost - net) : -net
    const base = `${r.date}|${r.description}|${r.cost}|${net}`
    const k = (seen.get(base) ?? 0) + 1; seen.set(base, k)
    out.push({ id: `csv-${hash(base)}-${k}`, date: r.date, description: r.description, cost: r.cost, currency: r.currency || null, category: r.category || null, payment, groupId: null, paid, owed })
  }
  return out
}
