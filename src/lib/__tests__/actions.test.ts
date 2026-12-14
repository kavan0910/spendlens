import { beforeEach, describe, expect, it } from 'vitest'
import { applyAction, previewAction, undoAction, type Data, type ToolCall } from '../actions'
import { wantsAction } from '../llm'
import { categorize, setCustomCategories } from '../categorize'
import { summarize } from '../analytics'
import type { Txn } from '../types'

const tx = (date: string, description: string, amount: number): Txn =>
  ({ id: `${date}|${description}|${amount}`, date, description, amount, category: categorize(description, amount), source: 't' })

let data: Data
const apply = (call: ToolCall) => {
  const r = applyAction(call, data)
  if (!r.ok) throw new Error(r.error)
  data = r.data
  setCustomCategories(data.customCategories) // the app does this on every render
  return r
}

beforeEach(() => {
  setCustomCategories([])
  data = {
    rules: {}, customCategories: [], txns: [
      tx('2026-01-05', 'REMITLY TRANSFER TO INDIA', -1109),
      tx('2026-02-05', 'Remitly Transfer', -1113),
      tx('2026-03-05', 'REMITLY CREDIT', 50),
      tx('2026-01-09', 'ZOMATO', -400),
      tx('2026-01-01', 'SALARY ACME', 5000),
    ],
  }
})

describe('recategorize', () => {
  const call: ToolCall = { name: 'recategorize_transactions', args: { match: ['remitly'], category: 'Money sent to parents', create_kind: 'expense' } }

  it('previews matches without changing anything', () => {
    const p = previewAction(call, data)
    expect(p.ok).toBe(true)
    expect(p.matched).toHaveLength(3)
    expect(p.newCategory?.name).toBe('Money sent to parents')
    expect(data.txns.every(t => t.category !== 'Money sent to parents')).toBe(true)
  })

  it('moves matches, creates the category, remembers the merchant, and counts it as spending', () => {
    const before = summarize(data.txns.filter(t => t.category !== 'Transfers'))
    const r = apply(call)
    expect(r.summary).toContain('3 transactions')
    expect(data.customCategories.map(c => c.name)).toEqual(['Money sent to parents'])
    expect(data.txns.filter(t => t.category === 'Money sent to parents')).toHaveLength(3)
    expect(Object.values(data.rules)).toContain('Money sent to parents')
    // Remitly sends money to other people, so it already counted as spending (Person Transfers): moving it to another expense category keeps the total
    expect(before.spend).toBe(400 + 1109 + 1113 - 50)
    const after = summarize(data.txns.filter(t => t.category !== 'Transfers'))
    expect(after.spend).toBe(before.spend)
  })

  it('a "transfer" kind keeps it out of the totals', () => {
    apply({ name: 'recategorize_transactions', args: { match: ['remitly'], category: 'Family transfers', create_kind: 'transfer' } })
    expect(summarize(data.txns.filter(t => t.category !== 'Transfers')).spend).toBeCloseTo(400 - 0, 5)
    expect(summarize(data.txns).spend).toBe(400)
  })

  it('filters by direction and does not save a rule for narrow matches', () => {
    const r = apply({ name: 'recategorize_transactions', args: { match: ['remitly'], category: 'Money sent to parents', direction: 'out' } })
    expect(r.summary).toContain('2 transactions')
    expect(data.rules).toEqual({})
  })

  it('undo restores categories, rules and the created category', () => {
    const original = structuredClone(data)
    const r = apply(call)
    data = undoAction(r.undo, data)
    setCustomCategories(data.customCategories)
    expect(data).toEqual(original)
  })

  it('reports no match / already done', () => {
    expect(previewAction({ name: 'recategorize_transactions', args: { match: ['nonexistent'], category: 'Dining' } }, data).error).toMatch(/No transactions match/)
    apply({ name: 'recategorize_transactions', args: { match: ['zomato'], category: 'Groceries' } })
    expect(previewAction({ name: 'recategorize_transactions', args: { match: ['zomato'], category: 'groceries' } }, data).error).toMatch(/already/)
  })

  it('uses an existing category case-insensitively', () => {
    const p = previewAction({ name: 'recategorize_transactions', args: { match: ['zomato'], category: 'groceries' } }, data)
    expect(p.newCategory).toBeUndefined()
    expect(p.title).toContain('“Groceries”')
  })
})

describe('category management', () => {
  it('creates, renames and deletes custom categories (and undoes)', () => {
    apply({ name: 'create_category', args: { name: 'Pets', kind: 'expense' } })
    apply({ name: 'recategorize_transactions', args: { match: ['zomato'], category: 'Pets' } })
    const ren = apply({ name: 'rename_category', args: { from: 'Pets', to: 'Pet care' } })
    expect(data.txns.find(t => t.description === 'ZOMATO')!.category).toBe('Pet care')
    expect(Object.values(data.rules)).toContain('Pet care')
    const del = apply({ name: 'delete_category', args: { name: 'Pet care' } })
    expect(data.customCategories).toHaveLength(0)
    expect(data.txns.find(t => t.description === 'ZOMATO')!.category).toBe('Other')
    data = undoAction(del.undo, data); setCustomCategories(data.customCategories)
    expect(data.txns.find(t => t.description === 'ZOMATO')!.category).toBe('Pet care')
    data = undoAction(ren.undo, data); setCustomCategories(data.customCategories)
    expect(data.customCategories.map(c => c.name)).toEqual(['Pets'])
  })

  it('protects built-in categories and duplicates', () => {
    expect(previewAction({ name: 'delete_category', args: { name: 'Dining' } }, data).error).toMatch(/built-in/)
    expect(previewAction({ name: 'rename_category', args: { from: 'Dining', to: 'Food' } }, data).error).toMatch(/built-in/)
    expect(previewAction({ name: 'create_category', args: { name: 'dining' } }, data).error).toMatch(/already exists/)
  })

  it('a "saving" category counts as invested, not spent', () => {
    apply({ name: 'recategorize_transactions', args: { match: ['zomato'], category: 'Emergency fund', create_kind: 'saving' } })
    const s = summarize(data.txns.filter(t => t.category !== 'Transfers'))
    expect(s.invested).toBe(400)
  })
})

describe('intent detection', () => {
  it('flags change requests but not questions', () => {
    for (const q of ['mark all the remitly transfers as money sent to parents', 'Move zomato to Eating out', 'create a category called Pets', 'rename Pets to Pet care', 'delete the Pets category', 'put all uber rides under Commute']) expect(wantsAction(q)).toBe(true)
    for (const q of ['Where can I cut spending the most?', 'Any unusual or duplicate charges?', 'Summarise my last month in 3 bullets', 'Which category is my biggest?', 'how much did I spend on remitly']) expect(wantsAction(q)).toBe(false)
  })
})
