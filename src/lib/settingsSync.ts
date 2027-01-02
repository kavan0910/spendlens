import { invest } from './bank'
import { RETIRED_KEYS, hadRetiredKey, merchantOf, ruleFor, type Category } from './categorize'
import type { Txn } from './types'
import type { Persisted } from './store'
import type { Bill } from './bills'
import { mergeSplits, type Splits } from './split'

/** The choices that must be the same on every device. Transactions themselves come from the server; these are YOUR decisions about them. */
export interface Settings {
  rules: Record<string, string>
  customCategories: Category[]
  fx: Record<string, number>
  netDeposits: Record<string, number>
  goals?: Record<string, number>      // goal targets as shares of income: save, invest
  overrides: Record<string, string>   // transaction id -> category you picked by hand
  currency: string
  added?: Txn[]                       // transactions you typed in by hand
  removed?: string[]                  // hand-added ones you deleted
  bills?: Record<string, Bill>        // bills attached to transactions (the photos are stored on the server separately)
  billsGone?: Record<string, number>  // when a bill was removed, so another device does not bring it back
  splits?: Splits                     // shared trip expenses and repayments (see split.ts)
  splitsGone?: Record<string, number> // when a split record was removed, so another device does not bring it back
}

/** JSON with object keys in a fixed order: the server rebuilds split records with another key order, which is not a change. */
export const stable = (v: unknown) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x))

export const isHand = (t: Pick<Txn, 'id'>) => t.id.startsWith('manual:')

export function extractSettings(s: Pick<Persisted, 'rules' | 'customCategories' | 'fx' | 'netDeposits' | 'currency' | 'txns' | 'goals'> & { removedManual?: string[]; bills?: Record<string, Bill>; billsGone?: Record<string, number>; splits?: Splits; splitsGone?: Record<string, number> }): Settings {
  const overrides: Record<string, string> = {}
  for (const t of s.txns) if (t.manual) overrides[t.id] = t.category
  return { rules: s.rules, customCategories: s.customCategories, fx: s.fx, netDeposits: s.netDeposits ?? {}, goals: s.goals ?? {}, overrides, currency: s.currency, added: s.txns.filter(isHand), removed: s.removedManual ?? [], bills: s.bills ?? {}, billsGone: s.billsGone ?? {}, splits: s.splits ?? {}, splitsGone: s.splitsGone ?? {} }
}

/**
 * Drops rules saved under a retired catch-all merchant key (see RETIRED_KEYS) and un-pins the transactions that
 * rule had pinned, so they are categorised again on their own merits.
 */
export function retireRules(rules: Record<string, string>): { rules: Record<string, string>; unpin: (t: Pick<Txn, 'description'>, category: string) => boolean } {
  const dead = Object.keys(rules).filter(k => RETIRED_KEYS.has(k))
  if (!dead.length) return { rules, unpin: () => false }
  const values = new Set(dead.map(k => rules[k]))
  const kept = { ...rules }
  for (const k of dead) delete kept[k]
  return { rules: kept, unpin: (t, category) => hadRetiredKey(t.description) && values.has(category) }
}

/** Applies retireRules to local state. Returns the same object when there is nothing to retire. */
export function retireLocal<T extends Pick<Persisted, 'rules' | 'txns'>>(s: T): T {
  const r = retireRules(s.rules)
  if (r.rules === s.rules) return s
  return { ...s, rules: r.rules, txns: s.txns.map(t => (t.manual && r.unpin(t, t.category) ? { ...t, manual: undefined } : t)) }
}

/** Puts remote settings into local state. Returns the same object when nothing changes, so it can never cause a render loop. */
export function applySettings<T extends Persisted>(s0: T, remote: Settings): T {
  const s = retireLocal(s0)
  let changed = s !== s0
  const ret = retireRules(remote.rules)
  const r = { ...remote, rules: ret.rules }
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  const rulesChanged = !same(s.rules, r.rules)
  const txns = s.txns.map(t => {
    const c = r.overrides[t.id]
    if (c && !ret.unpin(t, c)) {
      if (t.category !== c || !t.manual) { changed = true; return { ...t, category: c, manual: true } }
      return t
    }
    // rules made on another device apply here straight away, not only after the next bank sync
    const saved = rulesChanged && !t.manual ? r.rules[merchantOf(t.description)] : undefined, rule = saved && ruleFor(saved, t.amount)
    if (rule && rule !== t.category) { changed = true; return { ...t, category: rule } }
    return t
  })
  // hand-added transactions: bring in the ones made on another device, drop the ones deleted there
  const gone = new Set(remote.removed ?? [])
  const have = new Set(txns.map(t => t.id))
  const incoming = (remote.added ?? []).filter(t => !have.has(t.id) && !gone.has(t.id))
  const kept = txns.filter(t => !(isHand(t) && gone.has(t.id)))
  const handChanged = incoming.length > 0 || kept.length !== txns.length
  const removedManual = [...new Set([...(s.removedManual ?? []), ...gone])].slice(-2000)
  // a bill missing from the server copy is kept (an older app version may have saved without bills); only a newer removal drops it
  const { bills, billsGone } = mergeBills({ bills: s.bills ?? {}, billsGone: s.billsGone ?? {} }, { bills: remote.bills ?? {}, billsGone: remote.billsGone ?? {} })
  const billsChanged = !same(bills, s.bills ?? {}) || !same(billsGone, s.billsGone ?? {})
  const split = mergeSplits(s, remote)
  const splitsChanged = stable(split) !== stable({ splits: s.splits ?? {}, splitsGone: s.splitsGone ?? {} })
  const next = { ...s, splits: splitsChanged ? split.splits : s.splits, splitsGone: splitsChanged ? split.splitsGone : s.splitsGone, bills: billsChanged ? bills : s.bills, billsGone: billsChanged ? billsGone : s.billsGone, txns: handChanged ? [...kept, ...incoming] : txns, removedManual: same(removedManual, s.removedManual ?? []) ? s.removedManual : removedManual, rules: r.rules, customCategories: r.customCategories, fx: r.fx, netDeposits: r.netDeposits, goals: r.goals ?? s.goals ?? {}, currency: r.currency || s.currency }
  if (!changed && !handChanged && !billsChanged && !splitsChanged && next.removedManual === s.removedManual && same(s.rules, r.rules) && same(s.customCategories, r.customCategories) && same(s.fx, r.fx) && same(s.netDeposits ?? {}, r.netDeposits) && same(s.goals ?? {}, r.goals ?? s.goals ?? {}) && s.currency === next.currency) return s
  return next
}

export function mergeBills(a: { bills: Record<string, Bill>; billsGone: Record<string, number> }, b: { bills: Record<string, Bill>; billsGone: Record<string, number> }) {
  const billsGone: Record<string, number> = { ...a.billsGone }
  for (const [k, t] of Object.entries(b.billsGone)) billsGone[k] = Math.max(t, billsGone[k] ?? 0)
  const bills: Record<string, Bill> = {}
  for (const src of [a.bills, b.bills]) for (const [k, x] of Object.entries(src)) if (!bills[k] || x.at >= bills[k].at) bills[k] = x
  for (const [k, x] of Object.entries(bills)) { if ((billsGone[k] ?? 0) >= x.at) delete bills[k]; else delete billsGone[k] }
  return { bills, billsGone }
}

export const settingsApi = {
  get: () => invest.settingsGet(),
  merge: (settings: Settings) => invest.settingsMerge(settings),
  replace: (settings: Settings) => invest.settingsReplace(settings),
}
