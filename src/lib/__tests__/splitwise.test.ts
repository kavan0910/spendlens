import { describe, expect, it } from 'vitest'
import { isTransfer, summarize } from '../analytics'
import { reconcileSplitwise, swCategory, swStats, type SwPayload, type SwRecord } from '../splitwise'
import type { Txn } from '../types'

const bank = (o: Partial<Txn> & { id: string; amount: number }): Txn => ({ date: '2026-06-10', description: 'RESTAURANT', category: 'Dining', source: 'Bank', account: 'Bank Chequing', currency: 'CAD', ...o, id: `bank:plaid:${o.id}` })
const rec = (o: Partial<SwRecord> & { id: number }): SwRecord => ({ date: '2026-06-10', description: 'Dinner', cost: 100, currency: 'CAD', category: 'Dining out', payment: false, groupId: null, paid: 100, owed: 50, ...o })
const sw = (records: SwRecord[]): SwPayload => ({ connected: true, name: 'K', records })
const salary = bank({ id: 's', amount: 1000, category: 'Salary', description: 'PAYROLL', date: '2026-06-01' })

describe('reconcileSplitwise', () => {
  it('counts a split dinner you paid once, at your share', () => {
    const { txns, stats } = reconcileSplitwise([salary, bank({ id: 'a', amount: -100 })], sw([rec({ id: 1 })]))
    expect(summarize(txns).spend).toBe(50)
    expect(txns.find(t => t.id === 'bank:plaid:a')?.covered).toBe('sw:1')
    expect(isTransfer(txns.find(t => t.id === 'bank:plaid:a')!)).toBe(true)
    expect(txns.find(t => t.id === 'sw:1')).toMatchObject({ amount: -50, category: 'Dining', account: 'Splitwise' })
    expect(stats).toMatchObject({ rows: 1, covered: 1, unmatchedPaid: 0 })
  })

  it('adds your share of an expense somebody else paid', () => {
    const { txns } = reconcileSplitwise([salary], sw([rec({ id: 2, paid: 0, owed: 20, cost: 40 })]))
    expect(summarize(txns).spend).toBe(20)
  })

  it('counts nothing when you fronted the whole bill for others, but still covers the bank charge', () => {
    const { txns } = reconcileSplitwise([bank({ id: 'a', amount: -80 })], sw([rec({ id: 3, paid: 80, owed: 0, cost: 80 })]))
    expect(summarize(txns).spend).toBe(0)
    expect(txns.some(t => t.id === 'sw:3')).toBe(false)
  })

  it('treats a settle-up as a transfer on both sides, so neither counts as spending or income', () => {
    const paid = reconcileSplitwise([bank({ id: 'p', amount: -50, description: 'E-TRANSFER FRIEND', category: 'Person Transfers' })], sw([rec({ id: 4, payment: true, paid: 50, owed: 0, description: 'Payment' })]))
    expect(summarize(paid.txns).spend).toBe(0)
    const got = reconcileSplitwise([bank({ id: 'g', amount: 30, description: 'E-TRANSFER FROM FRIEND', category: 'Other Income' })], sw([rec({ id: 5, payment: true, paid: 0, owed: 30, description: 'Payment' })]))
    expect(summarize(got.txns).income).toBe(0)
  })

  it('does not cover a settle-up unless the amount is exact', () => {
    const { txns } = reconcileSplitwise([bank({ id: 'p', amount: -50.4 })], sw([rec({ id: 4, payment: true, paid: 50, owed: 0 })]))
    expect(txns.find(t => t.id === 'bank:plaid:p')?.covered).toBeUndefined()
  })

  it('matches a paid expense despite a small tip difference, but not a far-away date or another currency', () => {
    const near = reconcileSplitwise([bank({ id: 'a', amount: -100.6 })], sw([rec({ id: 1 })]))
    expect(near.stats.covered).toBe(1)
    const far = reconcileSplitwise([bank({ id: 'a', amount: -100, date: '2026-06-20' })], sw([rec({ id: 1 })]))
    expect(far.stats).toMatchObject({ covered: 0, unmatchedPaid: 1 })
    const fx = reconcileSplitwise([bank({ id: 'a', amount: -100, currency: 'USD' })], sw([rec({ id: 1 })]))
    expect(fx.stats.covered).toBe(0)
  })

  it('uses each bank row only once, picking the nearest date', () => {
    const rows = [bank({ id: 'near', amount: -100, date: '2026-06-10' }), bank({ id: 'far', amount: -100, date: '2026-06-13' })]
    const { txns } = reconcileSplitwise(rows, sw([rec({ id: 1 }), rec({ id: 2, date: '2026-06-12' })]))
    expect(txns.find(t => t.id === 'bank:plaid:near')?.covered).toBe('sw:1')
    expect(txns.find(t => t.id === 'bank:plaid:far')?.covered).toBe('sw:2')
  })

  it('still counts a paid expense with no bank row (cash), and reports it as unmatched', () => {
    const { txns, stats } = reconcileSplitwise([salary], sw([rec({ id: 1 })]))
    expect(summarize(txns).spend).toBe(50)
    expect(stats.unmatchedPaid).toBe(1)
    expect(swStats(txns).unmatchedPaid).toBe(1)
  })

  it('is idempotent and fully reverses when Splitwise is removed or an expense is deleted', () => {
    const start = [salary, bank({ id: 'a', amount: -100 })]
    const once = reconcileSplitwise(start, sw([rec({ id: 1 })])).txns
    const twice = reconcileSplitwise(once, sw([rec({ id: 1 })])).txns
    expect(twice).toEqual(once)
    const removed = reconcileSplitwise(once, { connected: false }).txns
    expect(removed.some(t => t.id.startsWith('sw:') || t.covered)).toBe(false)
    expect(summarize(removed).spend).toBe(100)
    const deleted = reconcileSplitwise(once, sw([])).txns
    expect(summarize(deleted).spend).toBe(100)
  })

  it('keeps a category you chose by hand and applies your merchant rules', () => {
    const first = reconcileSplitwise([], sw([rec({ id: 1, paid: 0 })])).txns
    const edited = first.map(t => (t.id === 'sw:1' ? { ...t, category: 'Travel', manual: true } : t))
    expect(reconcileSplitwise(edited, sw([rec({ id: 1, paid: 0 })])).txns.find(t => t.id === 'sw:1')?.category).toBe('Travel')
    expect(reconcileSplitwise([], sw([rec({ id: 9, paid: 0, description: 'Airbnb stay' })]), { airbnb: 'Housing' }).txns.length).toBe(1)
  })
})

describe('swCategory', () => {
  it('maps Splitwise sub-categories and falls back to the description', () => {
    expect(swCategory('Groceries', 'x', -1)).toBe('Groceries')
    expect(swCategory('Rent', 'x', -1)).toBe('Housing')
    expect(swCategory('Electricity', 'x', -1)).toBe('Utilities')
    expect(swCategory('Taxi', 'x', -1)).toBe('Transport')
    expect(swCategory('Hotel', 'x', -1)).toBe('Travel')
    expect(swCategory('General', 'Netflix subscription', -1)).toBe('Subscriptions')
    expect(swCategory(null, 'coffee at starbucks', -1)).toBe('Dining')
  })
})

import { commonPeople, parseSplitwiseCsv, recordsFromCsv } from '../splitwise'

const CSV = `Date,Description,Category,Cost,Currency,Sam P,Alex T
\n2026-06-10,Dinner,Dining out,100.00,CAD,50.00,-50.00
2026-06-11,Groceries,Groceries,"1,200.40",CAD,-300.10,300.10
2026-06-12,Payment,Payment,30.00,CAD,-30.00,30.00
2026-06-13,Payment,Payment,20.00,CAD,20.00,-20.00
2026-06-14,Lunch for Alex only,Dining out,15.00,CAD,15.00,-15.00
2026-06-15,Not mine,General,10.00,CAD,0.00,0.00
2026-06-16,Dinner,Dining out,100.00,CAD,50.00,-50.00
oops,bad row,,x,CAD,1,1

2026-06-30,Total balance, ,,CAD,-245.10,245.10
`

describe('Splitwise CSV import', () => {
  it('reads the columns, skips the footer and counts unreadable rows', () => {
    const f = parseSplitwiseCsv(CSV, 'trip.csv')
    expect(f.people).toEqual(['Sam P', 'Alex T'])
    expect(f.rows).toHaveLength(7)
    expect(f.skipped).toBe(1)
    expect(f.rows[1]).toMatchObject({ cost: 1200.4, category: 'Groceries', net: { 'Sam P': -300.1, 'Alex T': 300.1 } })
  })

  it('refuses a file that is not a Splitwise export', () => {
    expect(() => parseSplitwiseCsv('a,b\n1,2')).toThrow(/does not look like a Splitwise export/)
    expect(() => parseSplitwiseCsv('Date,Description,Category,Cost,Currency\n2026-01-01,x,y,1,CAD')).toThrow(/people/i)
  })

  it('derives your paid and owed amounts from your balance', () => {
    const recs = recordsFromCsv([parseSplitwiseCsv(CSV)], 'Sam P')
    const by = (d: string) => recs.find(r => r.date === d)!
    expect(by('2026-06-10')).toMatchObject({ paid: 100, owed: 50, payment: false, category: 'Dining out' })   // you paid, split 50/50
    expect(by('2026-06-11')).toMatchObject({ paid: 0, owed: 300.1 })                                           // Alex paid, you owe your share
    expect(by('2026-06-12')).toMatchObject({ payment: true, paid: 0, owed: 30 })                               // Alex paid you back
    expect(by('2026-06-13')).toMatchObject({ payment: true, paid: 20, owed: 0 })                               // you paid Alex
    expect(by('2026-06-14')).toMatchObject({ paid: 15, owed: 0 })                                              // fronted it all for Alex
    expect(recs.some(r => r.date === '2026-06-15')).toBe(false)                                                // not involved
  })

  it('gives identical rows distinct, stable ids', () => {
    const a = recordsFromCsv([parseSplitwiseCsv(CSV)], 'Sam P'), b = recordsFromCsv([parseSplitwiseCsv(CSV)], 'Sam P')
    const dinners = a.filter(r => r.description === 'Dinner')
    expect(dinners).toHaveLength(2)
    expect(new Set(a.map(r => r.id)).size).toBe(a.length)
    expect(a.map(r => r.id)).toEqual(b.map(r => r.id))
  })

  it('offers only people present in every file as "you"', () => {
    const f1 = parseSplitwiseCsv(CSV), f2 = parseSplitwiseCsv(CSV.replace('Alex T', 'Sam R'))
    expect(commonPeople([f1, f2])).toEqual(['Sam P'])
  })

  it('flows into the totals: shares replace the bank charges that match', () => {
    const recs = recordsFromCsv([parseSplitwiseCsv(CSV)], 'Sam P')
    const start = [salary, bank({ id: 'd', amount: -100, date: '2026-06-10' }), bank({ id: 'e', amount: -20, date: '2026-06-13', description: 'E-TRANSFER ALEX', category: 'Person Transfers' })]
    const { txns } = reconcileSplitwise(start, { connected: true, records: recs })
    // dinner 50 + groceries 300.10 + lunch fronted for Alex 0 + second dinner 50; the 20 e-transfer is a settle-up
    expect(Math.round(summarize(txns).spend * 100) / 100).toBe(400.1)
    expect(txns.find(t => t.id === 'bank:plaid:e')?.covered).toBeTruthy()
  })
})
