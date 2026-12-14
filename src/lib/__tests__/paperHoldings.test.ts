import { describe, expect, it } from 'vitest'
import { seedFromHoldings, yahooOf } from '../trading/holdings'
import type { Position } from '../invest'

const pos = (o: Partial<Position>): Position => ({ key: '', itemId: '', name: 'X', ticker: 'X', type: 'equity', accountId: 'a', account: 'A', accountType: 'investment', currency: 'USD', qty: 1, price: 1, value: 1, cost: null, isCash: false, sector: null, mic: null, securityId: 's', priceAsOf: null, leveraged: false, residual: false, ...o })

describe('yahooOf', () => {
  it('maps exchanges, crypto and share classes', () => {
    expect(yahooOf({ ticker: 'XEQT', mic: 'XTSE', type: 'etf' })).toBe('XEQT.TO')
    expect(yahooOf({ ticker: 'RCI.B', mic: 'XTSE', type: 'equity' })).toBe('RCI-B.TO')
    expect(yahooOf({ ticker: 'BRK.B', mic: 'XNYS', type: 'equity' })).toBe('BRK-B')
    expect(yahooOf({ ticker: 'BTC', mic: null, type: 'cryptocurrency' })).toBe('BTC-USD')
    expect(yahooOf({ ticker: null, mic: null, type: 'equity' })).toBeNull()
  })
})

describe('seedFromHoldings', () => {
  it('merges accounts with a weighted average cost, keeps cash apart, skips options', () => {
    const r = seedFromHoldings([
      pos({ ticker: 'AAPL', qty: 2, cost: 300 }), pos({ ticker: 'AAPL', qty: 1, cost: 200, accountId: 'b' }),
      pos({ ticker: 'CAD', isCash: true, type: 'cash', value: 500, currency: 'CAD' }),
      pos({ ticker: 'AAPL 250117C00200000', type: 'derivative', name: 'AAPL call' }),
      pos({ ticker: 'NVDA', qty: 1, cost: null }),
    ])
    expect(r.positions).toEqual([
      { symbol: 'AAPL', name: 'X', qty: 3, avgCost: 500 / 3, currency: 'USD' },
      { symbol: 'NVDA', name: 'X', qty: 1, avgCost: null, currency: 'USD' },
    ])
    expect(r.cash).toEqual([{ amount: 500, currency: 'CAD' }])
    expect(r.skipped).toEqual(['AAPL 250117C00200000'])
  })
})
