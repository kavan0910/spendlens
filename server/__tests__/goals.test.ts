import { describe, expect, it } from 'vitest'
import { combine, emptySettings, sanitizeSettings, type Settings } from '../settings.ts'

const S = (o: Partial<Settings>): Settings => ({ ...emptySettings(), ...o })

describe('goal targets in synced settings', () => {
  it('keeps shares of income between 0 and 1 and drops anything else', () => {
    const s = sanitizeSettings({ goals: { save: 0.25, invest: 0.1, bad: 2, neg: -0.1, txt: 'x' } })
    expect(s.goals).toEqual({ save: 0.25, invest: 0.1 })
  })
  it('a goal set on one device survives a merge with another', () => {
    const merged = combine(S({ goals: { save: 0.2 } }), S({ goals: { invest: 0.15 } }), 'merge', 'server')
    expect(merged.goals).toEqual({ save: 0.2, invest: 0.15 })
  })
  it('replace takes the edited goal', () => {
    const out = combine(S({ goals: { save: 0.2 } }), S({ goals: { save: 0.3 } }), 'replace', 'incoming')
    expect(out.goals).toEqual({ save: 0.3 })
  })
})
