import { describe, expect, it } from 'vitest'
import { combine, emptySettings, sanitizeSettings, type Settings } from '../settings.ts'

const S = (o: Partial<Settings>): Settings => ({ ...emptySettings(), ...o })

describe('settings merge', () => {
  it('a new empty device adopts the server settings and nothing is lost', () => {
    const server = S({ rules: { 'E-Transfer Alexbank': 'Transfers' }, fx: { USD: 1.41 }, currency: 'CAD', customCategories: [{ name: 'Family', color: '#fff', kind: 'expense' }] })
    expect(combine(server, emptySettings(), 'merge', 'server')).toEqual(server)
  })
  it('the first device to sync keeps everything it has when the server is empty', () => {
    const mine = S({ rules: { A: 'Dining' }, netDeposits: { tfsa: 30000 } })
    expect(combine(null, mine, 'merge')).toEqual(mine)
  })
  it('opening the app unions both sides and the server wins ties; a later edit from this device wins', () => {
    const server = S({ rules: { A: 'Dining', B: 'Housing' }, currency: 'CAD' })
    const local = S({ rules: { A: 'Shopping', C: 'Travel' }, currency: 'USD' })
    const opened = combine(server, local, 'merge', 'server')
    expect(opened.rules).toEqual({ A: 'Dining', B: 'Housing', C: 'Travel' })
    expect(opened.currency).toBe('CAD')
    expect(combine(server, local, 'merge', 'incoming').rules.A).toBe('Shopping')
  })
  it('a replace is authoritative, so a rule deleted by an undo stays deleted', () => {
    const server = S({ rules: { A: 'Dining', B: 'Housing' } })
    expect(combine(server, S({ rules: { B: 'Housing' } }), 'replace').rules).toEqual({ B: 'Housing' })
  })
  it('categories are unioned by name', () => {
    const a = S({ customCategories: [{ name: 'Family', color: '#111', kind: 'expense' }] }), b = S({ customCategories: [{ name: 'Pets', color: '#222', kind: 'expense' }, { name: 'Family', color: '#333', kind: 'expense' }] })
    const m = combine(a, b, 'merge', 'server')
    expect(m.customCategories.map(c => c.name).sort()).toEqual(['Family', 'Pets'])
    expect(m.customCategories.find(c => c.name === 'Family')!.color).toBe('#111')
  })
  it('sanitizes untrusted input: wrong types and oversized values are dropped', () => {
    const s = sanitizeSettings({ rules: { ok: 'Dining', bad: 5, ['x'.repeat(400)]: 'Y' }, fx: { USD: 1.4, EUR: 'no', NaN: NaN }, customCategories: [{ name: 'A', color: 'c', kind: 'k' }, { name: 3 }, null], currency: 7, overrides: 'nope' })
    expect(s.rules).toEqual({ ok: 'Dining' })
    expect(s.fx).toEqual({ USD: 1.4 })
    expect(s.customCategories).toHaveLength(1)
    expect(s.currency).toBe('')
    expect(s.overrides).toEqual({})
    expect(sanitizeSettings(null)).toEqual(emptySettings())
  })
})

describe('hand-added transactions', () => {
  const T = (id: string) => ({ id, date: '2026-11-15', description: 'Cafe', amount: -12.5, category: 'Dining', source: 'Added by hand', manual: true as const })
  it('are kept from both devices when merging', () => {
    const m = combine(S({ added: [T('manual:a')] }), S({ added: [T('manual:b')] }), 'merge')
    expect(m.added.map(t => t.id).sort()).toEqual(['manual:a', 'manual:b'])
  })
  it('a deleted one does not come back from another device', () => {
    const m = combine(S({ added: [], removed: ['manual:a'] }), S({ added: [T('manual:a')] }), 'merge')
    expect(m.added).toEqual([])
  })
  it('malformed rows are dropped', () => {
    const s = sanitizeSettings({ added: [T('manual:ok'), { ...T('bank:x') }, { ...T('manual:bad'), date: 'yesterday' }, { ...T('manual:nan'), amount: 'x' }] })
    expect(s.added.map(t => t.id)).toEqual(['manual:ok'])
  })
})
