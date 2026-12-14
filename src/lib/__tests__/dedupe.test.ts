import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { dedupe, keyOf, norm } from '../dedupe'
import { mergeBank, type BankItem, type ServerTxn } from '../bank'
import { parseFile } from '../parse'
import type { Txn } from '../types'

let n = 0
const tx = (date: string, description: string, amount: number, id?: string): Txn =>
  ({ id: id ?? `${date}|${description}|${amount}|1#${n++}`, date, description, amount, category: 'Other', source: 'f.csv' })
const bankTx = (date: string, description: string, amount: number): Txn =>
  ({ ...tx(date, description, amount, `bank:plaid:${n++}`), source: 'Bank', account: 'Bank Chequing ••1' })

describe('exact duplicates', () => {
  it('re-uploading the same transactions adds nothing', () => {
    const a = [tx('2026-01-05', 'NETFLIX', -649), tx('2026-01-06', 'SPOTIFY', -119)]
    const r = dedupe(a, a.map(t => ({ ...t, id: t.id + 'x' })))
    expect(r.fresh).toHaveLength(0)
    expect(r.duplicates).toHaveLength(2)
  })

  it('overlapping statements only add the new part', () => {
    const jan = [tx('2026-01-10', 'ZOMATO', -300), tx('2026-01-20', 'UBER', -200), tx('2026-01-28', 'AMAZON', -900)]
    const late = [tx('2026-01-20', 'UBER', -200), tx('2026-01-28', 'AMAZON', -900), tx('2026-02-03', 'NETFLIX', -649)]
    const r = dedupe(jan, late)
    expect(r.fresh.map(t => t.description)).toEqual(['NETFLIX'])
  })

  it('ignores case, spacing and punctuation differences between exports', () => {
    expect(norm('  STARBUCKS   #1234 -  Toronto ')).toBe('starbucks 1234 toronto')
    const r = dedupe([tx('2026-03-01', 'STARBUCKS  #1234', -5.5)], [tx('2026-03-01', 'Starbucks #1234', -5.50)])
    expect(r.fresh).toHaveLength(0)
  })

  it('keeps genuine repeat purchases: counted, not just matched', () => {
    const have = [tx('2026-03-01', 'COFFEE', -4)]
    const incoming = [tx('2026-03-01', 'COFFEE', -4), tx('2026-03-01', 'COFFEE', -4)]
    const r = dedupe(have, incoming)
    expect(r.fresh).toHaveLength(1)           // you really bought two; one was already imported
    expect(r.duplicates).toHaveLength(1)
    expect(dedupe([], incoming).fresh).toHaveLength(2)   // two identical lines in a first import are both kept
  })

  it('different date or amount is not a duplicate', () => {
    const have = [tx('2026-03-01', 'COFFEE', -4)]
    expect(dedupe(have, [tx('2026-03-02', 'COFFEE', -4)]).fresh).toHaveLength(1)
    expect(dedupe(have, [tx('2026-03-01', 'COFFEE', -4.01)]).fresh).toHaveLength(1)
  })

  it('never reuses a stored id', () => {
    const have = [tx('2026-03-01', 'COFFEE', -4, 'same-id')]
    const r = dedupe(have, [tx('2026-03-05', 'TEA', -3, 'same-id')])
    expect(r.fresh[0].id).not.toBe('same-id')
  })
})

describe('uploaded file vs connected bank', () => {
  it('treats the same purchase from both sources as one', () => {
    const file = [tx('2026-06-03', 'AMAZON.CA MKTP*AB12', -25.5)]
    const r = dedupe(file, [bankTx('2026-06-04', 'Amazon', -25.5)])        // posted a day later, cleaner name
    expect(r.fresh).toHaveLength(0)
    expect(dedupe([bankTx('2026-06-04', 'Amazon', -25.5)], file).fresh).toHaveLength(0)   // and the other way round
  })

  it('does not merge different merchants, amounts or distant dates', () => {
    const file = [tx('2026-06-03', 'AMAZON.CA', -25.5)]
    expect(dedupe(file, [bankTx('2026-06-03', 'Netflix', -25.5)]).fresh).toHaveLength(1)
    expect(dedupe(file, [bankTx('2026-06-03', 'Amazon', -25.6)]).fresh).toHaveLength(1)
    expect(dedupe(file, [bankTx('2026-06-12', 'Amazon', -25.5)]).fresh).toHaveLength(1)
  })

  it('one uploaded purchase absorbs only one bank purchase', () => {
    const file = [tx('2026-06-03', 'AMAZON.CA', -25.5)]
    const r = dedupe(file, [bankTx('2026-06-03', 'Amazon', -25.5), bankTx('2026-06-03', 'Amazon', -25.5)])
    expect(r.fresh).toHaveLength(1)
  })

  it('syncing a bank after uploading its statement does not double the records, and stays stable', () => {
    const item: BankItem = { id: 'i1', provider: 'plaid', institution: { name: 'Bank', id: null }, lastSync: 1, status: 'ok', error: null, count: 2, accounts: [{ id: 'a1', name: 'Chequing', mask: '1', type: 'depository', subtype: 'checking', balance: 1, currency: 'CAD' }] }
    const st = (id: string, date: string, d: string, amount: number): ServerTxn => ({ id: `bank:plaid:${id}`, itemId: 'i1', accountId: 'a1', date, description: d, amount, currency: 'CAD', pending: false, merchant: null, pfc: null })
    const uploaded = [tx('2026-06-03', 'LOBLAWS #123', -80), tx('2026-06-10', 'ROGERS WIRELESS', -95)]
    const server = [st('1', '2026-06-03', 'Loblaws', -80), st('2', '2026-06-10', 'Rogers Wireless', -95), st('3', '2026-06-12', 'Shell', -50)]
    const once = mergeBank(uploaded, server, [item], {})
    expect(once).toHaveLength(3)                                    // 2 uploaded + only the genuinely new Shell
    expect(once.filter(t => t.id.startsWith('bank:'))).toHaveLength(1)
    const twice = mergeBank(once, server, [item], {})               // next 5-minute sync
    expect(twice.map(t => t.id).sort()).toEqual(once.map(t => t.id).sort())
  })
})

describe('real statement files', () => {
  const csv = readFileSync('public/sample-statement.csv', 'utf8')
  const load = async (text: string, name: string) => (await parseFile(new File([text], name))).txns

  it('uploading the same statement twice creates no duplicates', async () => {
    const first = await load(csv, 'a.csv')
    const again = await load(csv, 'a.csv')
    const r = dedupe(first, again)
    expect(r.fresh).toHaveLength(0)
    expect(r.duplicates).toHaveLength(first.length)
  })

  it('same statement saved under a different file name is still recognised', async () => {
    const first = await load(csv, 'march.csv')
    expect(dedupe(first, await load(csv, 'copy of march (1).csv')).fresh).toHaveLength(0)
  })

  it('two overlapping slices of one statement merge to exactly the full statement', async () => {
    const lines = csv.trim().split('\n'), head = lines[0], body = lines.slice(1)
    const mid = Math.floor(body.length / 2)
    const A = await load([head, ...body.slice(0, mid + 15)].join('\n'), 'a.csv')    // 15 rows overlap
    const B = await load([head, ...body.slice(mid - 15)].join('\n'), 'b.csv')
    const merged = [...A, ...dedupe(A, B).fresh]
    const full = await load(csv, 'full.csv')
    expect(merged.length).toBe(full.length)
    expect(merged.map(keyOf).sort()).toEqual(full.map(keyOf).sort())
  })
})
