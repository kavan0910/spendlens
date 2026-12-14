import type { Txn } from './types'
import { BUILTIN, CATEGORIES, customColor, isBuiltin, merchantOf, type Category, type Kind } from './categorize'

/* Actions the AI can propose. Nothing changes until the user approves it in the chat,
   and every applied action can be undone. All functions here are pure. */

export interface Data { txns: Txn[]; rules: Record<string, string>; customCategories: Category[] }
export type ToolName = 'recategorize_transactions' | 'create_category' | 'rename_category' | 'delete_category'
export interface ToolCall { name: ToolName; args: Record<string, unknown> }
export interface Undo {
  txns: Record<string, string>                 // txn id -> previous category
  rules: Record<string, string | null>         // merchant key -> previous rule (null = none)
  add?: Category                               // category to re-add on undo
  remove?: string                              // category to remove on undo
  unpin?: string[]                             // txn ids that were not user-categorised before this action
}
export interface ActionItem {
  id: string
  call: ToolCall
  title: string
  status: 'pending' | 'applied' | 'dismissed' | 'undone'
  summary?: string
  undo?: Undo
}
export interface Preview {
  ok: boolean
  title: string
  error?: string
  matched: Txn[]
  total: number
  newCategory?: Category
  note?: string
}

const KINDS: Kind[] = ['income', 'expense', 'saving', 'transfer']
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const strs = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).map(str).filter(Boolean)
const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : undefined)
const kindArg = (v: unknown, fallback: Kind): Kind => (KINDS.includes(v as Kind) ? (v as Kind) : fallback)
const find = (name: string, all: Category[]) => all.find(c => c.name.toLowerCase() === name.toLowerCase())
const tidy = (n: string) => n.replace(/\s+/g, ' ').trim()
const bad = (title: string, error: string): Preview => ({ ok: false, title, error, matched: [], total: 0 })

/** Transactions matching the tool's filters (text on description / merchant, direction, dates, amounts). */
export function findMatches(args: Record<string, unknown>, txns: Txn[]): Txn[] {
  const terms = strs(args.match).map(t => t.toLowerCase())
  const skip = strs(args.exclude).map(t => t.toLowerCase())
  const dir = str(args.direction)
  const from = str(args.from_date), to = str(args.to_date)
  const min = num(args.min_amount), max = num(args.max_amount)
  if (!terms.length) return []
  return txns.filter(t => {
    const hay = `${t.description} ${merchantOf(t.description)}`.toLowerCase()
    if (!terms.some(x => hay.includes(x))) return false
    if (skip.some(x => hay.includes(x))) return false
    if (dir === 'out' && t.amount >= 0) return false
    if (dir === 'in' && t.amount <= 0) return false
    if (from && t.date < from) return false
    if (to && t.date > to) return false
    const a = Math.abs(t.amount)
    if (min !== undefined && a < min) return false
    if (max !== undefined && a > max) return false
    return true
  })
}

const isBroad = (a: Record<string, unknown>) => !str(a.direction) && !str(a.from_date) && !str(a.to_date) && num(a.min_amount) === undefined && num(a.max_amount) === undefined && a.remember !== false

export function previewAction(call: ToolCall, data: Data): Preview {
  const a = call.args
  const all = CATEGORIES
  switch (call.name) {
    case 'recategorize_transactions': {
      const name = tidy(str(a.category))
      if (!name) return bad('Recategorize transactions', 'No category was given.')
      if (name.length > 40) return bad('Recategorize transactions', 'Category name is too long.')
      if (!strs(a.match).length) return bad(`Move transactions to “${name}”`, 'No text to match was given.')
      const existing = find(name, all)
      const target = existing?.name ?? name
      const newCategory = existing ? undefined : { name, kind: kindArg(a.create_kind, 'expense'), color: customColor(data.customCategories.length) }
      const hits = findMatches(a, data.txns)
      const matched = hits.filter(t => t.category !== target)
      const title = `Move ${matched.length} transaction${matched.length === 1 ? '' : 's'} to “${target}”`
      if (!hits.length) return bad(`Move transactions to “${target}”`, `No transactions match ${strs(a.match).map(x => `“${x}”`).join(' or ')}.`)
      if (!matched.length) return bad(`Move transactions to “${target}”`, `All ${hits.length} matching transactions are already in “${target}”.`)
      return { ok: true, title, matched, total: matched.reduce((s, t) => s + Math.abs(t.amount), 0), newCategory, note: isBroad(a) ? 'Future imports from these merchants will use this category too.' : undefined }
    }
    case 'create_category': {
      const name = tidy(str(a.name))
      if (!name || name.length > 40) return bad('Add category', 'Give the category a short name (up to 40 characters).')
      if (find(name, all)) return bad(`Add category “${name}”`, `A category called “${find(name, all)!.name}” already exists.`)
      const kind = kindArg(a.kind, 'expense')
      return { ok: true, title: `Add category “${name}”`, matched: [], total: 0, newCategory: { name, kind, color: customColor(data.customCategories.length) } }
    }
    case 'rename_category': {
      const from = find(str(a.from), all), to = tidy(str(a.to))
      if (!from) return bad('Rename category', `There is no category called “${str(a.from)}”.`)
      if (isBuiltin(from.name)) return bad(`Rename “${from.name}”`, `“${from.name}” is a built-in category and can't be renamed. You can create a new category and move transactions into it.`)
      if (!to || to.length > 40) return bad(`Rename “${from.name}”`, 'Give the new name (up to 40 characters).')
      if (find(to, all) && find(to, all)!.name !== from.name) return bad(`Rename “${from.name}”`, `A category called “${find(to, all)!.name}” already exists.`)
      const matched = data.txns.filter(t => t.category === from.name)
      return { ok: true, title: `Rename “${from.name}” to “${to}”`, matched, total: matched.reduce((s, t) => s + Math.abs(t.amount), 0) }
    }
    case 'delete_category': {
      const cat = find(str(a.name), all)
      if (!cat) return bad('Delete category', `There is no category called “${str(a.name)}”.`)
      if (isBuiltin(cat.name)) return bad(`Delete “${cat.name}”`, `“${cat.name}” is a built-in category and can't be deleted.`)
      const dest = find(str(a.move_to), all) ?? BUILTIN.find(c => c.name === (cat.kind === 'income' ? 'Other Income' : 'Other'))!
      if (dest.name === cat.name) return bad(`Delete “${cat.name}”`, 'Choose a different category to move its transactions to.')
      const matched = data.txns.filter(t => t.category === cat.name)
      return { ok: true, title: `Delete “${cat.name}”${matched.length ? ` and move ${matched.length} transaction${matched.length === 1 ? '' : 's'} to “${dest.name}”` : ''}`, matched, total: matched.reduce((s, t) => s + Math.abs(t.amount), 0) }
    }
    default:
      return bad('Unknown action', `Unsupported action “${String(call.name)}”.`)
  }
}

export type ApplyResult = { ok: true; data: Data; summary: string; undo: Undo } | { ok: false; error: string }

export function applyAction(call: ToolCall, data: Data): ApplyResult {
  const p = previewAction(call, data)
  if (!p.ok) return { ok: false, error: p.error ?? 'This action can no longer be applied.' }
  const a = call.args
  const undo: Undo = { txns: {}, rules: {} }
  let customCategories = data.customCategories
  let rules = data.rules
  let txns = data.txns
  let summary = ''

  const move = (ids: Set<string>, cat: string) => {
    txns = txns.map(t => {
      if (!ids.has(t.id)) return t
      undo.txns[t.id] = t.category
      if (!t.manual) (undo.unpin ??= []).push(t.id)
      return { ...t, category: cat, manual: true }
    })
  }

  switch (call.name) {
    case 'recategorize_transactions': {
      const target = p.newCategory?.name ?? find(tidy(str(a.category)), CATEGORIES)!.name
      if (p.newCategory) { customCategories = [...customCategories, p.newCategory]; undo.remove = p.newCategory.name }
      move(new Set(p.matched.map(t => t.id)), target)
      if (isBroad(a)) {
        rules = { ...rules }
        for (const t of p.matched) {
          const key = merchantOf(t.description)
          if (!(key in undo.rules)) undo.rules[key] = rules[key] ?? null
          rules[key] = target
        }
      }
      summary = `Moved ${p.matched.length} transaction${p.matched.length === 1 ? '' : 's'} to “${target}”${p.newCategory ? ' (new category)' : ''}`
      break
    }
    case 'create_category': {
      customCategories = [...customCategories, p.newCategory!]
      undo.remove = p.newCategory!.name
      summary = `Added category “${p.newCategory!.name}”`
      break
    }
    case 'rename_category': {
      const from = find(str(a.from), CATEGORIES)!, to = tidy(str(a.to))
      undo.add = from
      undo.remove = to
      customCategories = customCategories.map(c => (c.name === from.name ? { ...c, name: to } : c))
      move(new Set(p.matched.map(t => t.id)), to)
      rules = { ...rules }
      for (const [k, v] of Object.entries(rules)) if (v === from.name) { undo.rules[k] = v; rules[k] = to }
      summary = `Renamed “${from.name}” to “${to}”`
      break
    }
    case 'delete_category': {
      const cat = find(str(a.name), CATEGORIES)!
      const dest = (find(str(a.move_to), CATEGORIES) ?? BUILTIN.find(c => c.name === (cat.kind === 'income' ? 'Other Income' : 'Other')))!
      undo.add = cat
      customCategories = customCategories.filter(c => c.name !== cat.name)
      move(new Set(p.matched.map(t => t.id)), dest.name)
      rules = { ...rules }
      for (const [k, v] of Object.entries(rules)) if (v === cat.name) { undo.rules[k] = v; delete rules[k] }
      summary = `Deleted “${cat.name}”${p.matched.length ? `, moved ${p.matched.length} transactions to “${dest.name}”` : ''}`
      break
    }
  }
  return { ok: true, data: { txns, rules, customCategories }, summary, undo }
}

export function undoAction(undo: Undo, data: Data): Data {
  const unpin = new Set(undo.unpin ?? [])
  const txns = data.txns.map(t => {
    if (!(t.id in undo.txns)) return t
    const { manual: _m, ...rest } = t
    return unpin.has(t.id) ? { ...rest, category: undo.txns[t.id] } : { ...t, category: undo.txns[t.id] }
  })
  const rules = { ...data.rules }
  for (const [k, v] of Object.entries(undo.rules)) { if (v === null) delete rules[k]; else rules[k] = v }
  let customCategories = data.customCategories
  if (undo.remove) customCategories = customCategories.filter(c => c.name !== undo.remove)
  if (undo.add && !customCategories.some(c => c.name === undo.add!.name)) customCategories = [...customCategories, undo.add]
  return { txns, rules, customCategories }
}
