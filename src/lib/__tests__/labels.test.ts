import { describe, expect, it } from 'vitest'
import { categoryFor, mergeBank, type BankItem, type ServerTxn } from '../bank'
import { categorize, merchantOf } from '../categorize'
import { summarize } from '../analytics'
import { applySettings, retireLocal } from '../settingsSync'
import type { Persisted } from '../store'
import type { Txn } from '../types'

const items: BankItem[] = [
  { id: 'eq', provider: 'plaid', institution: { name: 'EQ Bank', id: null }, lastSync: 1, status: 'ok', error: null, count: 0, accounts: [{ id: 'chq', name: 'Chequing', mask: '2999', type: 'depository', subtype: 'checking', balance: 0, currency: 'CAD' }] },
  { id: 'ws', provider: 'plaid', institution: { name: 'Wealthsimple', id: null }, lastSync: 1, status: 'ok', error: null, count: 0, accounts: [{ id: 'cash', name: 'Cash', mask: '0599', type: 'depository', subtype: 'checking', balance: 0, currency: 'CAD' }] },
]
const st = (id: string, description: string, amount: number, detailed: string, accountId: string, date = '2026-03-28'): ServerTxn => ({
  id: `bank:plaid:${id}`, itemId: accountId === 'cash' ? 'ws' : 'eq', accountId, date, description, amount, currency: 'CAD', pending: false, merchant: null,
  pfc: { primary: detailed.split('_').slice(0, 2).join('_'), detailed },
})

describe('money moving between your own connected accounts', () => {
  it('an e-Transfer to yourself that lands in another connected account is neither spending nor income', () => {
    const t = mergeBank([], [
      st('a', 'Interac e-Transfer sent to Alexandra Johnston-Sample', -3000, 'TRANSFER_OUT_ACCOUNT_TRANSFER', 'chq'),
      st('b', 'Deposit - INTERAC e-Transfer®', 3000, 'TRANSFER_IN_OTHER_TRANSFER_IN', 'cash', '2026-03-29'),
      st('c', 'Interac e-Transfer sent to sam', -50, 'TRANSFER_OUT_ACCOUNT_TRANSFER', 'chq'),
    ], items, {})
    expect(t.find(x => x.id.endsWith(':a'))?.category).toBe('Transfers')
    expect(t.find(x => x.id.endsWith(':b'))?.category).toBe('Transfers')
    expect(t.find(x => x.id.endsWith(':c'))?.category).toBe('Person Transfers')
    expect(summarize(t)).toMatchObject({ spend: 50, income: 0 })
  })
  it('a move into an investing account still counts once as invested; the arriving side is not salary', () => {
    const t = mergeBank([], [
      st('a', 'Transfer to Wealthsimple Ch', -1000, 'TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS', 'chq', '2025-08-16'),
      st('b', 'EQ BANK - Direct deposit', 1000, 'INCOME_SALARY', 'cash', '2025-08-18'),
    ], items, {})
    expect(t.find(x => x.id.endsWith(':a'))?.category).toBe('Investments')
    expect(t.find(x => x.id.endsWith(':b'))?.category).toBe('Transfers')
    expect(summarize(t)).toMatchObject({ invested: 1000, income: 0, spend: 0 })
  })
  it('does not pair amounts that differ or are far apart', () => {
    const t = mergeBank([], [
      st('a', 'Interac e-Transfer sent to sam', -100, 'TRANSFER_OUT_ACCOUNT_TRANSFER', 'chq', '2026-03-01'),
      st('b', 'Deposit - INTERAC e-Transfer®', 100, 'TRANSFER_IN_OTHER_TRANSFER_IN', 'cash', '2026-03-20'),
    ], items, {})
    expect(t.find(x => x.id.endsWith(':a'))?.category).toBe('Person Transfers')
  })
})

describe('labels', () => {
  it('insurance payouts are not salary, premiums are Health', () => {
    expect(categorize('Direct deposit from SUN LIFE', 450)).toBe('Health')
    expect(categorize('Auto-withdrawal by EQUITABLE LIFE', -200)).toBe('Health')
    expect(categorize('Direct deposit from BRAINRIDGE CONS', 3240)).toBe('Salary')
  })
  it('money-sending services count as spending even when the bank calls them account transfers', () => {
    expect(categoryFor('Auto-withdrawal by Remitly Canada', -1270, { primary: 'TRANSFER_OUT', detailed: 'TRANSFER_OUT_ACCOUNT_TRANSFER' }, {})).toBe('Person Transfers')
  })
  it('each payer behind "Direct deposit from" gets its own key', () => {
    expect(merchantOf('Direct deposit from SUN LIFE')).not.toBe(merchantOf('Direct deposit from BRAINRIDGE CONS'))
  })
})

describe('retired catch-all rules', () => {
  const row = (id: string, description: string, category: string, manual = true): Txn => ({ id, date: '2026-01-01', description, amount: -10, category, source: 'EQ', manual })
  const state = (txns: Txn[], rules: Record<string, string>) => ({ txns, rules, currency: 'CAD', apiKey: '', imports: [], customCategories: [], fx: {} }) as Persisted
  it('drops the rule and un-pins only what it pinned', () => {
    const s = retireLocal(state([
      row('1', 'Auto-withdrawal by VIRGIN PLUS', 'Investments'),
      row('2', 'Auto-withdrawal by WS Investments', 'Investments'),
      row('3', 'Auto-withdrawal by Fit4less', 'Dining'),       // picked by hand for another reason: kept
      row('4', 'NETFLIX', 'Investments'),
    ], { 'Auto Withdrawal By': 'Investments', Netflix: 'Subscriptions' }))
    expect(s.rules).toEqual({ Netflix: 'Subscriptions' })
    expect(s.txns.map(t => !!t.manual)).toEqual([false, false, true, true])
  })
  it('the same rule coming back from the server is ignored, along with the picks it made', () => {
    const s = applySettings(state([row('1', 'Auto-withdrawal by VIRGIN PLUS', 'Utilities', false)], {}),
      { rules: { 'Auto Withdrawal By': 'Investments' }, customCategories: [], fx: {}, netDeposits: {}, overrides: { 1: 'Investments' }, currency: 'CAD' })
    expect(s.rules).toEqual({})
    expect(s.txns[0]).toMatchObject({ category: 'Utilities' })
    expect(s.txns[0].manual).toBeFalsy()
  })
})

describe('card purchases the bank labels as transfers', () => {
  const out = { primary: 'TRANSFER_OUT', detailed: 'TRANSFER_OUT_OTHER_TRANSFER_OUT' }
  it('count as spending; card loads and real transfers do not', () => {
    expect(categoryFor('Merchant Transaction', -20, out, {})).toBe('Other')
    expect(categoryFor('Card Load', 20, { primary: 'TRANSFER_IN', detailed: 'TRANSFER_IN_OTHER_TRANSFER_IN' }, {})).toBe('Transfers')
    expect(categoryFor('Transfer to savings', -20, out, {})).toBe('Transfers')
  })
})
