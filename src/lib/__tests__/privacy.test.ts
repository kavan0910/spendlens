import { describe, expect, it, afterEach } from 'vitest'
import { MASK, maskAmount, maskText, setPrivate, amt, fig } from '../privacy'
import { money } from '../store'

afterEach(() => setPrivate(false))

describe('privacy mode', () => {
  it('keeps the sign and currency, hides the figure, always at the same length', () => {
    expect(maskAmount('$1,234.56')).toBe(`$${MASK}`)
    expect(maskAmount('-$98,765,432.10')).toBe(`-$${MASK}`)
    expect(maskAmount('$1.2K')).toBe(`$${MASK}`)
    expect(maskAmount('CA$5')).toBe(`CA$${MASK}`)
    expect(maskAmount('1.234,56 €')).toBe(`${MASK} €`)
    expect(maskAmount('₹12,34,567.00')).toBe(`₹${MASK}`)
  })
  it('masks the shared formatter only while privacy is on', () => {
    const $ = money('CAD')
    expect($.full(1234.5)).toBe('$1,234.50')
    setPrivate(true)
    expect($.full(1234.5)).not.toMatch(/\d/)
    expect($.compact(2_500_000)).not.toMatch(/\d/)
    expect(amt('$4,447.93')).toBe(`$${MASK}`)
    expect(fig(12.5)).toBe(MASK)
    setPrivate(false)
    expect($.full(1234.5)).toBe('$1,234.50')
  })
  it('masks money in assistant answers but leaves dates, counts and percentages', () => {
    setPrivate(true)
    const out = maskText('You spent $1,240.50 on groceries in March, 12% more. Rent was 2,000 CAD across 3 payments on 2026-03-01.')
    expect(out).toBe(`You spent $${MASK} on groceries in March, 12% more. Rent was ${MASK} CAD across 3 payments on 2026-03-01.`)
  })
})
