import { describe, expect, it } from 'vitest'
import { applySettings, extractSettings, stable, type Settings } from '../settingsSync'
import type { Persisted } from '../store'
import { sanitizeSplits, type Splits } from '../split'

const splits: Splits = { 'trip-1': { id: 'trip-1', kind: 'trip', at: 5, name: 'US road trip', home: 'CAD', people: [{ id: 'p1', name: 'Sam' }], createdAt: 1 } }
const state = (o: Partial<Persisted> = {}): Persisted => ({ txns: [], rules: {}, currency: 'CAD', apiKey: '', imports: [], customCategories: [], fx: {}, netDeposits: {}, ...o })
const wire = (s: Persisted): Settings => JSON.parse(JSON.stringify(extractSettings(s)))

describe('split records between devices', () => {
  it('travel from one device to another', () => {
    expect(applySettings(state(), wire(state({ splits }))).splits).toEqual(splits)
  })
  it('leave the state object alone when nothing changed, even if the server reordered keys', () => {
    const s = applySettings(state(), wire(state({ splits, splitsGone: { x: 1 } })))
    expect(applySettings(s, wire(s))).toBe(s)
    const t = { ...s, ...{ splits: { 'trip-1': { createdAt: 1, ...splits['trip-1'] } } } }
    expect(applySettings(t, { ...wire(t), ...sanitizeSplits(t.splits, t.splitsGone) })).toBe(t)
  })
  it('compare equal to the server copy whatever the key order, so pulling on focus keeps working', () => {
    const s = state({ splits: { ...splits, e1: { id: 'e1', kind: 'expense', at: 6, tripId: 'trip-1', date: '2026-11-09', description: 'Gas', amount: 40, currency: 'USD', method: 'cash', category: 'Travel', split: { mode: 'equal', among: ['me', 'p1'] } } } })
    const mine = extractSettings(s), back = { ...mine, ...sanitizeSplits(s.splits, s.splitsGone) }
    expect(JSON.stringify(back)).not.toBe(JSON.stringify(mine))
    expect(stable(back)).toBe(stable(mine))
  })
  it('are removed when another device deleted them', () => {
    const s = applySettings(state({ splits }), { ...wire(state()), splitsGone: { 'trip-1': 9 } })
    expect(s.splits).toEqual({})
    expect(s.splitsGone).toEqual({ 'trip-1': 9 })
  })
  it('stay when the server copy has no splits field', () => {
    const { splits: _s, splitsGone: _g, ...old } = wire(state())
    expect(applySettings(state({ splits }), old).splits).toEqual(splits)
  })
})
