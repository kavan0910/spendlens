import { describe, expect, it } from 'vitest'
import { parseBill } from '../bills'

describe('parseBill', () => {
  it('reads items, tax and total', () => {
    const b = parseBill(JSON.stringify({ merchant: 'Walmart', date: '2026-11-02', currency: 'usd', items: [{ name: 'Great Value Milk 1gal', qty: 2, price: 6.48 }, { name: 'Bananas', qty: 1, price: '1.24' }], tax: 0.5, total: 8.22 }))
    expect(b.merchant).toBe('Walmart')
    expect(b.currency).toBe('USD')
    expect(b.items).toEqual([{ name: 'Great Value Milk 1gal', qty: 2, price: 6.48 }, { name: 'Bananas', qty: 1, price: 1.24 }])
    expect(b.total).toBe(8.22)
  })

  it('tolerates code fences, missing fields and junk prices', () => {
    const b = parseBill('```json\n{"items":[{"name":"Soap","price":"$3.99"},{"name":"","price":2}]}\n```')
    expect(b.items).toEqual([{ name: 'Soap', qty: 1, price: 3.99 }])
    expect(b.total).toBe(3.99)       // falls back to the sum of the items
    expect(b.date).toBe('')
  })

  it('reads tip, discount and tax-free lines when they are there', () => {
    const b = parseBill(JSON.stringify({ items: [{ name: 'Milk', price: 4, taxed: false }, { name: 'Soap', price: 6, taxed: true }], tax: 0.78, tip: 2, discount: -1, total: 11.78 }))
    expect(b.items).toEqual([{ name: 'Milk', qty: 1, price: 4, untaxed: true }, { name: 'Soap', qty: 1, price: 6 }])
    expect(b).toMatchObject({ tip: 2, discount: 1 })
  })

  it('works out what was paid in cash and what by card', () => {
    const cash = (o: object) => parseBill(JSON.stringify({ items: [{ name: 'Bag', price: 147.5 }], tax: 9.44, discount: 29.5, total: 127.44, ...o })).cash
    expect(cash({ paid_cash: 89, paid_card: 38.44 })).toBe(89)
    expect(cash({ paid_cash: 100, paid_card: 38.44, change: 11 })).toBe(89)
    expect(cash({ paid_cash: 140, change: 12.56 })).toBe(127.44)
    expect(cash({ paid_card: 127.44 })).toBe(0)
    expect(cash({})).toBeUndefined()
    // the card slip repeats the amount: never guess from a sum that is off
    expect(cash({ paid_cash: 89, paid_card: 76.88 })).toBe('unclear')
    expect(cash({ paid_cash: 89 })).toBe('unclear')
    expect(cash({ paid_card: 38.44 })).toBe('unclear')
  })

  it('rejects images that are not bills', () => {
    expect(() => parseBill('{"items":[]}')).toThrow(/No purchased items/)
    expect(() => parseBill('not json')).toThrow(/Could not read/)
  })
})
