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

  it('rejects images that are not bills', () => {
    expect(() => parseBill('{"items":[]}')).toThrow(/No purchased items/)
    expect(() => parseBill('not json')).toThrow(/Could not read/)
  })
})
