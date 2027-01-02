import { beforeEach, describe, expect, it } from 'vitest'
import { accountLabel, ago, categoryFor, mergeBank, plaidCategory, type BankItem, type ServerTxn } from '../bank'
import { merchantOf, setCustomCategories } from '../categorize'
import { summarize } from '../analytics'
import type { Txn } from '../types'

beforeEach(() => setCustomCategories([]))

const item: BankItem = {
  id: 'i1', provider: 'plaid', institution: { name: 'American Express', id: 'ins_10' }, lastSync: 1, status: 'ok', error: null, count: 0,
  accounts: [{ id: 'a1', name: 'Gold Card', mask: '1007', type: 'credit', subtype: 'credit card', balance: 100, currency: 'CAD' }],
}
const st = (id: string, description: string, amount: number, detailed: string | null = null, extra: Partial<ServerTxn> = {}): ServerTxn => ({
  id: `bank:plaid:${id}`, itemId: 'i1', accountId: 'a1', date: '2026-06-01', description, amount, currency: 'CAD', pending: false, merchant: null,
  pfc: detailed ? { primary: detailed.split('_').slice(0, 2).join('_'), detailed } : null, ...extra,
})

describe('category mapping', () => {
  it('maps Plaid categories', () => {
    expect(plaidCategory({ primary: 'INCOME', detailed: 'INCOME_WAGES' })).toBe('Salary')
    expect(plaidCategory({ primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_GROCERIES' })).toBe('Groceries')
    expect(plaidCategory({ primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_COFFEE' })).toBe('Dining')
    expect(plaidCategory({ primary: 'RENT_AND_UTILITIES', detailed: 'RENT_AND_UTILITIES_RENT' })).toBe('Housing')
    expect(plaidCategory(null)).toBeNull()
  })
  it('never counts card payments or own-account transfers (they would be counted twice)', () => {
    expect(categoryFor('PAYMENT RECEIVED - THANK YOU', 750, { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' }, {})).toBe('Transfers')
    expect(categoryFor('AMEX PAYMENT', -750, { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' }, {})).toBe('Credit Card Payments')
    expect(categoryFor('Card Load', -80, { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' }, {})).toBe('Transfers')
    expect(categoryFor('TO SAVINGS', -300, { primary: 'TRANSFER_OUT', detailed: 'TRANSFER_OUT_ACCOUNT_TRANSFER' }, {})).toBe('Transfers')
  })
  it('prefers keyword rules, then the provider guess, and respects user rules', () => {
    expect(categoryFor('NETFLIX.COM', -16, { primary: 'ENTERTAINMENT', detailed: 'ENTERTAINMENT_TV_AND_MOVIES' }, {})).toBe('Subscriptions')
    expect(categoryFor('SOME BISTRO', -40, { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_RESTAURANT' }, {})).toBe('Dining')
    expect(categoryFor('REMITLY CANADA', -500, { primary: 'TRANSFER_OUT', detailed: 'TRANSFER_OUT_OTHER_TRANSFER_OUT' }, { 'Remitly Canada': 'Family' })).toBe('Family')
  })
})

describe('merging the bank feed', () => {
  const rules = {}
  it('adds new transactions with account labels, signed correctly', () => {
    const out = mergeBank([], [st('1', 'STARBUCKS', -5.5, 'FOOD_AND_DRINK_COFFEE'), st('2', 'PAYROLL', 2100, 'INCOME_WAGES')], [item], rules)
    expect(out).toHaveLength(2)
    expect(out.find(t => t.description === 'STARBUCKS')).toMatchObject({ category: 'Dining', account: 'American Express Gold Card ••1007', source: 'American Express', amount: -5.5 })
    expect(out.find(t => t.description === 'PAYROLL')!.category).toBe('Salary')
  })
  it('keeps categories the user changed, and updates pending -> posted without duplicates', () => {
    const first = mergeBank([], [st('1', 'SHELL', -50, 'TRANSPORTATION_GAS', { pending: true })], [item], rules)
    const edited = first.map(t => ({ ...t, category: 'Travel', manual: true }))
    const second = mergeBank(edited, [st('1', 'SHELL', -50, 'TRANSPORTATION_GAS', { pending: false })], [item], rules)
    expect(second).toHaveLength(1)
    expect(second[0]).toMatchObject({ category: 'Travel', pending: false })
    // the pending one disappears and a posted one with a new id arrives
    const third = mergeBank(second, [st('1p', 'SHELL', -50.2, 'TRANSPORTATION_GAS')], [item], rules)
    expect(third.map(t => t.id)).toEqual(['bank:plaid:1p'])
  })
  it('keeps uploaded-file transactions, drops disconnected bank ones', () => {
    const upload: Txn = { id: 'u1', date: '2026-05-01', description: 'ZOMATO', amount: -100, category: 'Dining', source: 'file.csv' }
    const out = mergeBank([upload], [st('1', 'STARBUCKS', -5, 'FOOD_AND_DRINK_COFFEE')], [item], rules)
    expect(out).toHaveLength(2)
    const after = mergeBank(out, [], [], rules)
    expect(after).toEqual([upload])
  })
  it('a paid-off card that is connected is counted once: its purchases, not the bill payment', () => {
    const txns = mergeBank([], [
      st('c1', 'AMAZON.CA', -100, 'GENERAL_MERCHANDISE_ONLINE_MARKETPLACES'),
      st('c2', 'PAYMENT RECEIVED - THANK YOU', 100, 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT', { date: '2026-06-03' }),
      st('b1', 'Auto-withdrawal by AMEX BILL PYMT', -100, 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT', { accountId: 'chq' }),
      st('b2', 'ACME PAYROLL', 2000, 'INCOME_WAGES', { accountId: 'chq' }),
    ], [item], rules)
    expect(txns.find(t => t.id.endsWith('b1'))).toMatchObject({ category: 'Credit Card Payments', cardPaid: 'bank:plaid:c2' })
    expect(txns.find(t => t.id.endsWith('c2'))?.category).toBe('Transfers')
    const s = summarize(txns)
    expect(s.spend).toBe(100)
    expect(s.income).toBe(2000)
  })
  it('a bill payment for a card that is not connected (or not synced yet) counts as spending', () => {
    const pay = st('b1', 'Auto-withdrawal by AMEX BILL PYMT', -100, 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT', { accountId: 'chq' })
    expect(summarize(mergeBank([], [pay], [item], rules)).spend).toBe(100)
    // a "payment received" of the same amount weeks away is a different payment
    const far = mergeBank([], [pay, st('c2', 'PAYMENT RECEIVED - THANK YOU', 100, 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT', { date: '2026-07-01' })], [item], rules)
    expect(summarize(far).spend).toBe(100)
    // removing the card brings the payment back into spending
    const linked = mergeBank([], [pay, st('c2', 'PAYMENT RECEIVED - THANK YOU', 100, 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT')], [item], rules)
    expect(summarize(linked).spend).toBe(0)
    expect(summarize(mergeBank(linked, [pay], [item], rules)).spend).toBe(100)
  })
})

describe('real-world bank quirks', () => {
  const credit = { credit: true }
  it('e-Transfers to people count as spending (banks mislabel them as account transfers); rent e-Transfers are Housing', () => {
    const acctTransfer = { primary: 'TRANSFER_OUT', detailed: 'TRANSFER_OUT_ACCOUNT_TRANSFER' }
    expect(categoryFor('Interac e-Transfer sent to Remitly', -1109.47, acctTransfer, {})).toBe('Person Transfers')
    expect(categoryFor('Interac e-Transfer received from Sam', 444.3, { primary: 'TRANSFER_IN', detailed: 'TRANSFER_IN_TRANSFER_IN_FROM_APPS' }, {})).toBe('Person Transfers')
    expect(categoryFor('Interac e-Transfer sent to raghu rent', -750, { primary: 'RENT_AND_UTILITIES', detailed: 'RENT_AND_UTILITIES_RENT' }, {})).toBe('Housing')
    // but genuine moves between your own accounts are still excluded
    expect(categoryFor('Transfer from 124402999 to 200718224', -5000, acctTransfer, {})).toBe('Transfers')
  })
  it('card cash-back and refunds reduce spending instead of counting as income', () => {
    const p = { primary: 'TRANSFER_IN', detailed: 'TRANSFER_IN_OTHER_TRANSFER_IN' }
    expect(categoryFor('Cash Back Credit Issued', 201.49, p, {}, credit)).toBe('Other')
    expect(categoryFor('Cash Back Credit Issued', 201.49, p, {})).toBe('Other Income')    // on a bank account it is income
    const t = mergeBank([], [st('1', 'AMAZON', -300, 'GENERAL_MERCHANDISE_ONLINE_MARKETPLACES'), { ...st('2', 'Cash Back Credit Issued', 201.49), pfc: p }], [item], {})
    const s = summarize(t.filter(x => x.category !== 'Transfers'))
    expect(s.income).toBe(0)
    expect(s.spend).toBeCloseTo(98.51)
  })
  it('card loads between your own accounts are excluded on both sides', () => {
    expect(categoryFor('Card Load', -80, null, {})).toBe('Transfers')
    expect(categoryFor('Card Load', 80, null, {})).toBe('Transfers')
  })
  it('trusts the bank when it says money went to investments', () => {
    // a rule made for one "Auto-withdrawal by ..." payee must not catch the others
    expect(categoryFor('Auto-withdrawal by AMEX BILL PYMT', -43.99, { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' }, { 'Ws Investments': 'Investments' })).toBe('Credit Card Payments')
    expect(categoryFor('Auto-withdrawal by WS Investments', -3540, { primary: 'TRANSFER_OUT', detailed: 'TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS' }, {})).toBe('Investments')
  })
  it('improves automatic categories on later syncs but never overrides the user', () => {
    const old = mergeBank([], [st('1', 'Interac e-Transfer sent to Sam', -50, 'TRANSFER_OUT_ACCOUNT_TRANSFER')], [item], {})
    const stale = old.map(t => ({ ...t, category: 'Transfers' }))                      // what an older version had stored
    expect(mergeBank(stale, [st('1', 'Interac e-Transfer sent to Sam', -50, 'TRANSFER_OUT_ACCOUNT_TRANSFER')], [item], {})[0].category).toBe('Person Transfers')
    const pinned = stale.map(t => ({ ...t, manual: true }))
    expect(mergeBank(pinned, [st('1', 'Interac e-Transfer sent to Sam', -50, 'TRANSFER_OUT_ACCOUNT_TRANSFER')], [item], {})[0].category).toBe('Transfers')
  })
})

describe('helpers', () => {
  it('labels accounts and formats time', () => {
    expect(accountLabel(item, 'a1')).toBe('American Express Gold Card ••1007')
    expect(ago(null)).toBe('never')
    expect(ago(1000, 1000 + 5 * 60 * 1000)).toBe('5 min ago')
  })
})

import { applySettings, extractSettings } from '../settingsSync'
import type { Persisted } from '../store'

describe('settings that follow you across devices', () => {
  const base = (over: Partial<Persisted> = {}): Persisted => ({ txns: [], rules: {}, currency: 'INR', apiKey: '', imports: [], customCategories: [], fx: {}, netDeposits: {}, purgedUploads: true, ...over })
  const tx = (id: string, category: string, manual?: boolean) => ({ id, date: '2026-11-01', description: id, amount: -5, category, source: 's', ...(manual ? { manual } : {}) })

  it('extracts rules, categories, rates, deposits, currency and only the categories you picked by hand', () => {
    const s = extractSettings(base({ rules: { A: 'Dining' }, fx: { USD: 1.4 }, currency: 'CAD', netDeposits: { tfsa: 100 }, txns: [tx('a', 'Dining', true), tx('b', 'Other')] }))
    expect(s).toMatchObject({ rules: { A: 'Dining' }, fx: { USD: 1.4 }, currency: 'CAD', netDeposits: { tfsa: 100 }, overrides: { a: 'Dining' } })
  })
  it('a new device adopts them, including hand-picked categories on transactions it already has', () => {
    const phone = base({ txns: [tx('a', 'Other'), tx('b', 'Other')] })
    const r = applySettings(phone, { rules: { A: 'Dining' }, customCategories: [], fx: { USD: 1.4 }, netDeposits: {}, overrides: { a: 'Transfers' }, currency: 'CAD' })
    expect(r.currency).toBe('CAD')
    expect(r.rules).toEqual({ A: 'Dining' })
    expect(r.txns.find(t => t.id === 'a')).toMatchObject({ category: 'Transfers', manual: true })
    expect(r.txns.find(t => t.id === 'b')!.category).toBe('Other')
  })
  it('applying settings that already match changes nothing (so it can never loop)', () => {
    const s = base({ rules: { A: 'Dining' }, currency: 'CAD', txns: [tx('a', 'Transfers', true)] })
    expect(applySettings(s, extractSettings(s))).toBe(s)
  })
  it('a server copy without bills (older app version, or a device that never had them) does not delete bills here', () => {
    const b = { merchant: 'Shop', date: '2026-11-01', currency: 'CAD', items: [{ name: 'Milk', qty: 1, price: 5 }], tax: 0, total: 5, at: 10 }
    const phone = base({ bills: { a: b } })
    const r = applySettings(phone, { rules: {}, customCategories: [], fx: {}, netDeposits: {}, overrides: {}, currency: '' })
    expect(r.bills).toEqual({ a: b })
    expect(applySettings(phone, { ...extractSettings(phone), bills: {}, billsGone: {} }).bills).toEqual({ a: b })
  })
    it('bills attached on another device appear here, and ones removed there disappear', () => {
    const b = { merchant: 'Shop', date: '2026-11-01', currency: 'CAD', items: [{ name: 'Milk', qty: 1, price: 5 }], tax: 0, total: 5, hasImage: true, at: 10 }
    const laptop = base({ bills: { old: { ...b, at: 1 } } })
    const r = applySettings(laptop, { ...extractSettings(laptop), bills: { a: b }, billsGone: { old: 5 } })
    expect(r.bills).toEqual({ a: b })
    expect(r.billsGone).toEqual({ old: 5 })
    expect(extractSettings(r)).toMatchObject({ bills: { a: b }, billsGone: { old: 5 } })
    expect(applySettings(r, extractSettings(r))).toBe(r)
  })
})

describe('Paid me back', () => {
  const inn = { primary: 'TRANSFER_IN', detailed: 'TRANSFER_IN_TRANSFER_IN_FROM_APPS' }, rules = { [merchantOf('Interac e-Transfer received from Sam')]: 'Paid me back' }
  it('is remembered for money from that person, and what you send them stays spending', () => {
    expect(categoryFor('Interac e-Transfer received from Sam', 40, inn, rules)).toBe('Paid me back')
    expect(categoryFor('Interac e-Transfer sent to Sam', -25, inn, rules)).toBe('Person Transfers')
  })
  it('lowers spending and is never income', () => {
    const t = (id: string, amount: number, category: string) => ({ id, date: '2027-01-01', description: id, amount, category, source: 'x' })
    expect(summarize([t('dinner', -100, 'Dining'), t('back', 40, 'Paid me back')])).toMatchObject({ income: 0, spend: 60, refunds: 40 })
  })
})
