import { describe, expect, it } from 'vitest'
import { summarize } from '../analytics'
import { applyFx } from '../fx'
import { ME, allocate, groupsOf, itemBill, applySplits, homeShares, homeTotal, incoming, mergeSplits, nativeShares, paymentHome, personInUse, personRate, sanitizeSplits, tripIds, tripTotals, type SplitExpense, type SplitPayment, type SplitRec, type Splits, type SplitTrip } from '../split'
import type { Txn } from '../types'

const trip: SplitTrip = { id: 't', kind: 'trip', at: 1, name: 'Road trip', home: 'CAD', createdAt: 1, people: [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Ben' }, { id: 'c', name: 'Cal' }] }
const all = [ME, 'a', 'b', 'c']
const exp = (o: Partial<SplitExpense>): SplitExpense => ({ id: 'e', kind: 'expense', at: 1, tripId: 't', date: '2026-12-28', description: 'Dinner', amount: 100, currency: 'CAD', method: 'card', category: 'Dining', split: { mode: 'equal', among: all }, ...o })
const pay = (o: Partial<SplitPayment>): SplitPayment => ({ id: 'p', kind: 'payment', at: 1, tripId: 't', personId: 'a', date: '2026-12-30', amount: 25, currency: 'CAD', method: 'etransfer', ...o })
const S = (...r: SplitRec[]): Splits => Object.fromEntries([trip, ...r].map(x => [x.id, x]))
const tx = (o: Partial<Txn>): Txn => ({ id: 'bank:1', date: '2026-12-28', description: 'Dinner', amount: -100, category: 'Dining', source: 'Bank', currency: 'CAD', ...o })
const person = (s: Splits, id: string, t = trip) => tripTotals(s, t).people.find(p => p.person.id === id)!

describe('dividing money', () => {
  it('always adds up to the cent, and a leftover cent is mine', () => {
    expect(allocate(10000, { me: 1, a: 1, b: 1 })).toEqual({ me: 3334, a: 3333, b: 3333 })
    for (let t = 1; t < 400; t++) for (const n of [1, 2, 3, 4, 7]) {
      const parts = allocate(t, Object.fromEntries(Array.from({ length: n }, (_, i) => [i ? `p${i}` : ME, 1])))
      expect(Object.values(parts).reduce((a, b) => a + b, 0)).toBe(t)
    }
  })
  it('splits between only some people, and by exact amounts', () => {
    expect(nativeShares(exp({ split: { mode: 'equal', among: ['a', 'b'] } }))).toEqual({ a: 5000, b: 5000 })
    expect(nativeShares(exp({ split: { mode: 'exact', amounts: { me: 10.1, a: 89.9 } } }))).toEqual({ me: 1010, a: 8990 })
  })
  it('refuses a split that does not add up', () => {
    expect(nativeShares(exp({ split: { mode: 'exact', amounts: { me: 10, a: 80 } } }))).toBeNull()
    expect(nativeShares(exp({ split: { mode: 'exact', amounts: { me: 110, a: -10 } } }))).toBeNull()
    expect(nativeShares(exp({ split: { mode: 'equal', among: [] } }))).toBeNull()
  })
})

describe('currency', () => {
  const usd = (o: Partial<SplitExpense>) => exp({ currency: 'USD', ...o })
  it('uses what the card charged, then my rate, then the trip cash rate (cash only), then the reference rate', () => {
    const t = { home: 'CAD', cashRates: { USD: 1.45 } }
    const full = { charged: 143.21, rate: 1.5, refRate: 1.4 }
    expect(homeTotal(usd({ method: 'cash', ...full }), t)).toMatchObject({ total: 14321, from: 'charged' })
    expect(homeTotal(usd({ method: 'cash', rate: 1.5, refRate: 1.4 }), t)).toMatchObject({ total: 15000, from: 'own' })
    expect(homeTotal(usd({ method: 'cash', refRate: 1.4 }), t)).toMatchObject({ total: 14500, from: 'cash' })
    expect(homeTotal(usd({ method: 'card', refRate: 1.4 }), t)).toMatchObject({ total: 14000, from: 'reference' })
  })
  it('never treats USD as CAD when there is no rate', () => {
    const e = usd({})
    expect(homeTotal(e, trip)).toBeNull()
    const s = S(e), t = tripTotals(s, trip)
    expect(t.needRate).toHaveLength(1)
    expect(t.outstanding).toBe(0)
    expect(person(s, 'a').noRate).toEqual({ USD: 2500 })
  })
  it('converted shares still add up to the converted total', () => {
    const e = usd({ amount: 33.33, refRate: 1.4364 })
    expect(Object.values(homeShares(e, trip)!).reduce((a, b) => a + b, 0)).toBe(Math.round(33.33 * 1.4364 * 100))
  })
  it('shows what the debt is made of: USD cash, USD card and CAD', () => {
    const s = S(usd({ id: '1', amount: 40, method: 'cash', rate: 1.4 }), usd({ id: '2', amount: 80, charged: 116 }), exp({ id: '3', amount: 60 }))
    const a = person(s, 'a')
    expect(a.parts.map(p => [p.currency, p.method, p.native, p.home]).sort()).toEqual([['CAD', 'card', 1500, 1500], ['USD', 'card', 2000, 2900], ['USD', 'cash', 1000, 1400]])
    expect(a.balance).toBe(5800)
  })
  it('paying back the same USD clears the debt exactly', () => {
    const s = S(usd({ id: '1', amount: 40, method: 'cash', rate: 1.4 }), usd({ id: '2', amount: 80, charged: 116 }))
    const r = personRate(person(s, 'a'), 'USD')!
    expect(paymentHome(pay({ amount: 30, currency: 'USD', rate: r }), 'CAD')).toBe(4300)
    expect(person({ ...s, p: pay({ amount: 30, currency: 'USD', rate: r }) }, 'a').balance).toBe(0)
  })
})

describe('who owes me', () => {
  it('handles money lent to one person, part payments and overpayments', () => {
    const loan = exp({ amount: 50, currency: 'USD', method: 'cash', rate: 1.4, split: { mode: 'equal', among: ['b'] } })
    expect(person(S(loan), 'b').balance).toBe(7000)
    expect(person(S(loan), 'a').balance).toBe(0)
    expect(person(S(loan, pay({ personId: 'b', amount: 30 })), 'b').balance).toBe(4000)
    const t = tripTotals(S(loan, pay({ personId: 'b', amount: 80 })), trip)
    expect(t).toMatchObject({ outstanding: 0, credit: 1000, mine: 0 })
  })
  it('what everyone owes plus my share is the whole trip', () => {
    const t = tripTotals(S(exp({ id: '1', amount: 100.01 }), exp({ id: '2', amount: 33.37, currency: 'USD', refRate: 1.4364 })), trip)
    expect(t.owed + t.mine).toBe(t.total)
  })
  it('knows who cannot be removed, and what belongs to a trip', () => {
    const s = S(exp({ split: { mode: 'equal', among: [ME, 'a'] } }), pay({ personId: 'b' }))
    expect([personInUse(s, 't', 'a'), personInUse(s, 't', 'b'), personInUse(s, 't', 'c')]).toEqual([true, true, false])
    expect(tripIds(s, 't').sort()).toEqual(['e', 'p', 't'])
  })
})

describe('my spending', () => {
  const spend = (txns: Txn[], s: Splits, rates: Record<string, number> = {}) => summarize(applyFx(applySplits(txns, s), 'CAD', rates).txns).spend
  it('$100 dinner split 4 ways and paid back by three e-Transfers is $25 of spending', () => {
    const back = ['a', 'b', 'c'].map(p => tx({ id: `bank:${p}`, amount: 25, category: 'Person Transfers', description: 'e-Transfer' }))
    const s = S(exp({ txnId: 'bank:1' }), ...['a', 'b', 'c'].map(p => pay({ id: `p${p}`, personId: p, txnId: `bank:${p}` })))
    expect(spend([tx({}), ...back], s)).toBe(25)
    const sum = summarize(applySplits([tx({}), ...back.map(t => ({ ...t, category: 'Other Income' }))], s))
    expect([sum.spend, sum.income]).toEqual([25, 0])
  })
  it('cash adds my share, unless the withdrawal already counts', () => {
    const cash = exp({ amount: 40, currency: 'USD', method: 'cash', rate: 1.4 })
    expect(spend([], S(cash))).toBe(14)
    expect(spend([], S({ ...cash, skipMine: true }))).toBe(0)
    expect(spend([], S({ ...cash, split: { mode: 'equal', among: ['a'] } }))).toBe(0)
  })
  it('a purchase that was all for others is not my spending', () => {
    expect(spend([tx({})], S(exp({ txnId: 'bank:1', split: { mode: 'equal', among: ['a'] } })))).toBe(0)
  })
  it('a foreign purchase counts my share at its saved rate, not today\'s', () => {
    expect(spend([tx({ currency: 'USD' })], S(exp({ txnId: 'bank:1', currency: 'USD', refRate: 1.4 })), { USD: 9 })).toBe(35)
  })
  it('only the repaid part of a bigger deposit is left out', () => {
    const r = applySplits([tx({ id: 'bank:d', amount: 100, category: 'Other Income' })], S(pay({ txnId: 'bank:d', amount: 30 })))
    expect(summarize(r).income).toBe(70)
  })
  it('keeps the debt and my share when the bank row disappears, and restores the full price when the split is removed', () => {
    const s = S(exp({ txnId: 'bank:1' }))
    expect(spend([], s)).toBe(25)
    expect(person(s, 'a').balance).toBe(2500)
    expect(spend([tx({})], S())).toBe(100)
  })
  it('leaves rows Splitwise handles alone and never changes the originals', () => {
    const t = tx({ covered: 'sw:1' }), u = tx({})
    expect(applySplits([t], S(exp({ txnId: 'bank:1' })))[0]).toBe(t)
    applySplits([u], S(exp({ txnId: 'bank:1' })))
    expect(u.amount).toBe(-100)
    const same = [u]
    expect(applySplits(same, {})).toBe(same)
  })
})

describe('syncing devices', () => {
  it('the newest edit wins and a side without the record never deletes it', () => {
    const old = exp({ at: 1 }), edit = exp({ at: 5, amount: 60 })
    expect(mergeSplits({ splits: { e: edit } }, { splits: { e: old } }).splits.e).toBe(edit)
    expect(mergeSplits({ splits: { e: edit } }, {}).splits.e).toBe(edit)
  })
  it('a deleted record stays deleted, unless it was edited after', () => {
    expect(mergeSplits({ splits: { e: exp({ at: 1 }) } }, { splitsGone: { e: 2 } }).splits).toEqual({})
    expect(mergeSplits({ splits: { e: exp({ at: 3 }) } }, { splitsGone: { e: 2 } })).toMatchObject({ splits: { e: { at: 3 } }, splitsGone: {} })
  })
  it('keeps good records through cleaning unchanged and drops bad ones', () => {
    const good = S(exp({ currency: 'USD', rate: 1.4, charged: 140, refRate: 1.3, skipMine: true, txnId: 'bank:1' }), pay({ rate: 1.4, txnId: 'bank:2' }))
    good.t = { ...trip, cashRates: { USD: 1.45 } }
    expect(sanitizeSplits(JSON.parse(JSON.stringify(good)), { x: 5, y: 'no' })).toEqual({ splits: good, splitsGone: { x: 5 } })
    expect(sanitizeSplits({ a: { ...exp({}), id: 'a', amount: -5 }, b: { ...exp({}), id: 'b', currency: 'usd' }, c: null, d: { ...exp({}), id: 'zzz' } }, null).splits).toEqual({})
  })
})

describe('a scanned bill, item by item', () => {
  const bill = (o: object = {}) => ({ mode: 'items' as const, tax: 7.8, items: [{ name: 'Steak', price: 40, who: ['a'] }, { name: 'Pasta', price: 20, who: ['b'] }, { name: 'Nachos', price: 15, who: [ME, 'a', 'b'] }, { name: 'Milk', price: 5, who: ['c'], untaxed: true }], ...o })
  it('gives each person their items before and after tax', () => {
    const b = itemBill(bill())
    expect(b).toMatchObject({ before: 8000, tax: 780, after: 8780, unassigned: [], problem: null })
    expect(b.items.map(i => [i.before, i.tax, i.after])).toEqual([[4000, 416, 4416], [2000, 208, 2208], [1500, 156, 1656], [500, 0, 500]])
    expect(b.people.a).toMatchObject({ before: 4500, tax: 468, after: 4968 })
    expect(b.people.c).toMatchObject({ before: 500, tax: 0, after: 500 })
    expect(nativeShares(exp({ amount: 87.8, split: bill() }))).toEqual({ me: 552, a: 4968, b: 2760, c: 500 })
  })
  it('tip and discounts follow the price of each item', () => {
    expect(itemBill(bill({ extra: 16 })).people.a.extra).toBe(900)
    expect(itemBill(bill({ extra: -8 })).people.c).toMatchObject({ extra: -50, after: 450 })
  })
  it('people always add up to the bill to the cent, whatever the prices', () => {
    for (let n = 1; n < 300; n++) {
      const rule = { mode: 'items' as const, tax: n * 0.37 % 9, extra: (n % 7) - 2, items: Array.from({ length: 1 + n % 6 }, (_, i) => ({ name: `i${i}`, price: 3 + (n * 7.13 * (i + 1)) % 40, who: all.slice(0, 1 + (n + i) % 4), untaxed: i > 0 && (n + i) % 3 === 0 })) }
      const b = itemBill(rule), sum = Object.values(b.people).reduce((a, p) => a + p.after, 0)
      expect(sum).toBe(b.after)
      for (const p of Object.values(b.people)) expect(p.before + p.tax + p.extra).toBe(p.after)
      expect(nativeShares(exp({ amount: b.after / 100, split: rule }))).not.toBeNull()
    }
  })
  it('is refused until every item has someone and the total matches', () => {
    const open = bill({ items: [{ name: 'Steak', price: 40, who: [] }], tax: 0 })
    expect(itemBill(open).unassigned).toEqual([0])
    expect(nativeShares(exp({ amount: 40, split: open }))).toBeNull()
    expect(nativeShares(exp({ amount: 90, split: bill() }))).toBeNull()
    expect(itemBill(bill({ items: [{ name: 'Milk', price: 5, who: ['a'], untaxed: true }] })).problem).toBe('no-taxed-item')
  })
  it('converts a USD bill and only my items are my spending', () => {
    const s = S(exp({ amount: 87.8, currency: 'USD', refRate: 1.4, split: bill() }))
    expect(person(s, 'a').balance).toBe(6955)
    expect(tripTotals(s, trip).owed + tripTotals(s, trip).mine).toBe(12292)
    expect(summarize(applySplits([], s)).spend).toBeCloseTo(7.73)
    expect(personInUse(s, 't', 'c')).toBe(true)
  })
  it('bills and groups survive saving', () => {
    const g = { id: 'g', kind: 'group' as const, at: 2, name: 'Road crew', people: trip.people }
    const s = { ...S(exp({ amount: 87.8, hasImage: true, split: bill({ extra: 1 }) })), g }
    expect(sanitizeSplits(JSON.parse(JSON.stringify(s)), {}).splits).toEqual(s)
    expect(groupsOf(s)).toEqual([g])
    expect(applySplits([], { g })).toEqual([])
  })
})

describe('paid partly by card, partly in cash', () => {
  const t: SplitTrip = { id: 't', kind: 'trip', at: 1, name: 'Trip', home: 'CAD', createdAt: 1, people: [{ id: 'a', name: 'Ana' }] }
  const e: SplitExpense = { id: 'e', kind: 'expense', at: 1, tripId: 't', date: '2027-01-01', description: 'Hotel', amount: 100, currency: 'USD', method: 'card', category: 'Travel', cash: 40, charged: 87, refRate: 1.4, split: { mode: 'equal', among: [ME, 'a'] } }
  const row = { id: 'bank:1', date: '2027-01-01', description: 'HOTEL', amount: -87, category: 'Travel', source: 'Bank', currency: 'CAD' }
  it('each part keeps its own rate', () => {
    expect(homeTotal(e, t)).toMatchObject({ total: 8700 + 5600, cash: 5600, from: 'charged' })
    expect(homeTotal({ ...e, charged: undefined, rate: 1.5 }, t)!.total).toBe(15000)
    expect(homeTotal({ ...e, refRate: undefined }, t)!.total).toBe(8700 + 5800)
    expect(homeTotal(e, { ...t, cashRates: { USD: 1.3 } })!.cash).toBe(5200)
    const p = tripTotals({ t, e }, t).people[0]
    expect(p.owed).toBe(7150)
    expect(p.parts).toEqual([{ currency: 'USD', method: 'card', native: 3000, home: 4350 }, { currency: 'USD', method: 'cash', native: 2000, home: 2800 }])
  })
  it('my share counts once: the card part on its transaction, the cash part as a row', () => {
    const sum = (x: SplitExpense, tx = [row]) => applySplits(tx, { t, e: x }).map(r => [r.id, r.amount])
    expect(sum({ ...e, txnId: 'bank:1' }).sort()).toEqual([['bank:1', -43.5], ['split:e', -28]])
    expect(sum({ ...e, txnId: 'bank:1', skipMine: true })).toEqual([['bank:1', -43.5]])
    expect(sum(e, [])).toEqual([['split:e', -71.5]])
    expect(sum({ ...e, skipMine: true }, [])).toEqual([['split:e', -43.5]])
  })
  it('spending stays the same once it is matched, even when the bank calls it a transfer', () => {
    const x = { ...e, cash: undefined }, spent = (txns: Txn[], r: SplitExpense) => summarize(applySplits(txns, { t, e: r })).spend
    expect(spent([], x)).toBe(43.5)
    expect(spent([{ ...row, category: 'Transfers' }], { ...x, txnId: 'bank:1' })).toBe(43.5)
  })
  it('what a friend paid is only a record', () => {
    const r: SplitExpense = { ...e, paidBy: 'a', split: { mode: 'equal', among: ['a'] } }
    expect(tripTotals({ t, r }, t)).toMatchObject({ total: 0, mine: 0, outstanding: 0, needRate: [], broken: [] })
    expect(applySplits([], { t, r: { ...r, id: 'r', split: { mode: 'equal', among: [ME] } } })).toEqual([])
    expect(personInUse({ t, e: { ...r, split: { mode: 'equal', among: [ME] } } }, 't', 'a')).toBe(true)
    expect(sanitizeSplits({ e: r }, {}).splits).toEqual({ e: r })
    expect(sanitizeSplits({ e: { ...e, cash: 100 } }, {}).splits.e).not.toHaveProperty('cash')
  })
})

describe('e-Transfers that arrive', () => {
  const dinner = exp({ amount: 100 })   // each friend owes 25
  const got = (amount: number, from = 'ANA MARIA LOPEZ', o: Partial<Txn> = {}) => tx({ id: 'bank:in', date: '2027-01-02', description: `Interac e-Transfer received from ${from}`, amount, category: 'Transfers', ...o })
  it('marks a friend paid when the name and the amount match, once', () => {
    const s = S(dinner), { auto, ask } = incoming(s, {}, [got(25)])
    expect(ask).toEqual([])
    expect(auto.map(a => a.payment)).toEqual([{ id: 'payment-auto:bank:in', kind: 'payment', at: Date.parse('2027-01-02'), tripId: 't', personId: 'a', date: '2027-01-02', amount: 25, currency: 'CAD', method: 'etransfer', txnId: 'bank:in', auto: true }])
    const after = { ...s, [auto[0].payment.id]: auto[0].payment }
    expect(person(after, 'a').balance).toBe(0)
    expect(incoming(after, {}, [got(25)])).toEqual({ auto: [], ask: [] })
    expect(sanitizeSplits(after, {}).splits).toEqual(after)
  })
  it('asks when only the name or only the amount matches', () => {
    expect(incoming(S(dinner), {}, [got(10)])).toMatchObject({ auto: [], ask: [{ named: true, payment: { personId: 'a', amount: 10 } }] })
    expect(incoming(S(dinner), {}, [got(25, 'J SMITH')]).ask.map(a => [a.named, a.payment.personId])).toEqual([[false, 'a'], [false, 'b'], [false, 'c']])
    expect(incoming(S(dinner), {}, [got(7, 'J SMITH')])).toEqual({ auto: [], ask: [] })
  })
  it('links a repayment you already wrote down instead of counting it again', () => {
    const half = pay({ id: 'p1', at: 5, amount: 12.5, date: '2027-01-01' }), s = S(dinner, half)   // 12.50 left, and 12.50 arrives
    const r = incoming(s, {}, [got(12.5)])
    expect(r).toMatchObject({ ask: [], auto: [{ linked: true, payment: { ...half, at: 6, txnId: 'bank:in' } }] })
    const after = { ...s, p1: r.auto[0].payment }
    expect(person(after, 'a').balance).toBe(1250)
    expect(incoming(after, {}, [got(12.5)])).toEqual({ auto: [], ask: [] })
    expect(incoming(S(dinner, { ...half, method: 'cash' }), {}, [got(12.5)]).auto[0].linked).toBeUndefined()
  })
  it('an automatic record never beats a later deletion on another device', () => {
    const p = incoming(S(dinner), {}, [got(25)]).auto[0].payment
    expect(mergeSplits({ splits: {}, splitsGone: { [p.id]: Date.parse('2027-01-03') } }, { splits: { [p.id]: p } }).splits).toEqual({})
  })
  it('still counts as paid when it is what you asked for before the total changed', () => {
    const t = { ...trip, asked: { a: { at: 1, via: 'email' as const, amount: 2000 } } }
    expect(incoming({ ...S(dinner), t }, {}, [got(20)]).auto).toHaveLength(1)
  })
  it('leaves alone what you dismissed, older or pending money, other deposits and names that fit two friends', () => {
    expect(incoming(S(dinner), { 'payment-auto:bank:in': 5 }, [got(25)])).toEqual({ auto: [], ask: [] })
    for (const o of [{ date: '2026-12-27' }, { pending: true }, { description: 'Direct deposit from ANA LOPEZ' }, { currency: 'USD' }, { amount: -25 }]) expect(incoming(S(dinner), {}, [got(25, 'ANA', o)])).toEqual({ auto: [], ask: [] })
    const two = { ...trip, people: [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Ana L' }] }
    expect(incoming({ ...S(exp({ amount: 90, split: { mode: 'equal', among: [ME, 'a', 'b'] } })), t: two }, {}, [got(30, 'ANA LOPEZ')]).auto).toEqual([])
    expect(incoming(S(dinner), {}, [got(25, 'Joana Lopez')]).auto).toEqual([])
  })
})

describe('what a friend paid for me', () => {
  const dinner = exp({ amount: 100 })   // each friend owes 25
  const snack = exp({ id: 'sn', description: 'Snacks', amount: 20, paidBy: 'a', forMe: 8, split: { mode: 'equal', among: [ME] } })
  it('comes off what they owe and nobody else, and counts as my spending', () => {
    const s = S(dinner, snack), t = tripTotals(s, trip)
    expect(person(s, 'a')).toMatchObject({ owed: 2500, covered: 800, paid: 0, balance: 1700 })
    expect(person(s, 'b').balance).toBe(2500)
    expect([t.total, t.mine, t.outstanding]).toEqual([10000, 2500, 1700 + 2500 + 2500])
    expect(applySplits([], S(snack)).map(r => [r.id, r.amount, r.currency])).toEqual([['split:sn', -8, 'CAD']])
    expect(sanitizeSplits(s, {}).splits).toEqual(s)
  })
  it('uses a rate, and waits for one when there is none', () => {
    const us = { ...snack, currency: 'USD', amount: 10, forMe: 10 }
    expect(person(S(dinner, { ...us, rate: 1.4 }), 'a').balance).toBe(2500 - 1400)
    const none = S(dinner, us)
    expect(person(none, 'a').balance).toBe(2500)
    expect(tripTotals(none, trip).needRate.map(e => e.id)).toEqual(['sn'])
  })
  it('can leave me owing them', () => expect(person(S(dinner, { ...snack, amount: 40, forMe: 40 }), 'a').balance).toBe(-1500))
  it('an e-Transfer for the rest marks them paid', () => {
    const d = tx({ id: 'bank:z', date: '2027-01-02', description: 'Interac e-Transfer received from ANA LOPEZ', amount: 17, category: 'Transfers' })
    expect(incoming(S(dinner, snack), {}, [d]).auto).toHaveLength(1)
  })
})
