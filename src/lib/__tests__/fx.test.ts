import { describe, expect, it } from 'vitest'
import { applyFx, convertAmount, homeRates } from '../fx'
import { summarize } from '../analytics'
import type { Txn } from '../types'

const tx = (id: string, amount: number, category: string, currency?: string): Txn => ({ id, date: '2026-10-01', description: id, amount, category, source: 's', currency })

describe('currency handling', () => {
  const data = [tx('a', -100, 'Dining', 'CAD'), tx('b', -3540, 'Investments', 'USD'), tx('c', 5, 'Other Income', 'USD'), tx('d', 3500, 'Transfers', 'USD'), tx('e', -10, 'Dining')]
  it('leaves foreign amounts out of totals when there is no rate (instead of adding USD as CAD)', () => {
    const r = applyFx(data, 'CAD', {})
    expect(r.missing).toEqual([{ currency: 'USD', count: 2, total: 3545 }])    // transfers never need a rate
    const s = summarize(r.txns.filter(t => t.category !== 'Transfers'))
    expect(s.invested).toBe(0)
    expect(s.spend).toBe(110)
  })
  it('converts with the user\'s rate', () => {
    const r = applyFx(data, 'CAD', { USD: 1.4 })
    expect(r.missing).toEqual([])
    const s = summarize(r.txns.filter(t => t.category !== 'Transfers'))
    expect(s.invested).toBeCloseTo(3540 * 1.4)
    expect(s.income).toBeCloseTo(7)
  })
  it('does not touch the original transactions', () => {
    applyFx(data, 'CAD', { USD: 1.4 })
    expect(data[1].amount).toBe(-3540)
  })
})

describe('display currency (home currency stays CAD)', () => {
  const data = [tx('a', -100, 'Dining'), tx('b', -10, 'Dining', 'USD'), tx('c', 50, 'Other Income', 'CAD')]
  const rates = { CAD: 1, USD: 1.4, EUR: 1.5 }       // 1 unit in CAD
  it('converts everything into the chosen currency, whichever currency it happened in', () => {
    const r = applyFx(data, 'CAD', rates, 'EUR')
    expect(r.txns.map(t => +t.amount.toFixed(4))).toEqual([+(-100 / 1.5).toFixed(4), +(-14 / 1.5).toFixed(4), +(50 / 1.5).toFixed(4)])
    expect(r.foreign).toEqual(['USD'])
  })
  it('shows CAD unchanged when CAD is the display currency, and converts only the foreign rows', () => {
    const r = applyFx(data, 'CAD', rates, 'CAD')
    expect(r.txns.map(t => t.amount)).toEqual([-100, -14, 50])
  })
  it('converts one amount for the transaction list; null when its rate is unknown', () => {
    expect(convertAmount(data[1], 'CAD', 'EUR', rates)).toBeCloseTo(-14 / 1.5)
    expect(convertAmount(data[0], 'CAD', 'USD', rates)).toBeCloseTo(-100 / 1.4)
    expect(convertAmount(data[1], 'CAD', 'CAD', {})).toBeNull()
  })
  it('your own rate beats the fetched one', () => {
    expect(homeRates('CAD', { USD: 1.3 }, { USD: 1.4, EUR: 1.5 })).toEqual({ USD: 1.3, EUR: 1.5, CAD: 1 })
  })
})
