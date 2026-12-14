import { describe, expect, it } from 'vitest'
import { allocation, applyQuotes, assess, fixMislabelledCurrency, isLeveraged, manualReturn, mergeSnapshots, optionExpiry, trackedReturn, classify, concentration, dcaStats, monthlyFlows, plOf, positions, returns, summarize, toBase, valueSeries, xirr, type InvestItem, type InvSnapshot, type InvTxn } from '../invest'
import { scoreHeadline, summarizeSentiment } from '../sentiment'
import { adjustSplits, annualVol, beta, dailyReturns, maxDrawdown, momentum, priceRisk } from '../risk'

const sec = (id: string, name: string, ticker: string | null, type: string, ccy = 'CAD') => ({ id, name, ticker, type, isCash: type === 'cash', currency: ccy, mic: null, sector: null, industry: null })
const item: InvestItem = {
  id: 'i', name: 'WS', provider: 'plaid', status: 'ok', error: null, asOf: 1,
  accounts: [{ id: 'tfsa', name: 'TFSA', mask: '1', type: 'investment', subtype: 'tfsa', balance: 0, currency: 'CAD' }, { id: 'rrsp', name: 'RRSP', mask: '2', type: 'investment', subtype: 'rrsp', balance: 0, currency: 'USD' }],
  securities: { v: sec('v', 'Vanguard S&P 500', 'VFV', 'etf'), a: sec('a', 'Apple', 'AAPL', 'equity', 'USD'), c: sec('c', 'Cash', null, 'cash'), x: sec('x', 'Bitcoin', 'BTC', 'cryptocurrency') },
  holdings: [
    { accountId: 'tfsa', securityId: 'v', quantity: 100, price: 100, value: 10000, costBasis: 8000, currency: 'CAD', priceAsOf: null },
    { accountId: 'rrsp', securityId: 'a', quantity: 10, price: 200, value: 2000, costBasis: 1500, currency: 'USD', priceAsOf: null },
    { accountId: 'tfsa', securityId: 'c', quantity: 500, price: 1, value: 500, costBasis: null, currency: 'CAD', priceAsOf: null },
  ],
  txns: [], snapshots: [],
}
const pos = positions([item])

describe('positions & summary', () => {
  it('builds positions with account labels and treats cash separately', () => {
    expect(pos).toHaveLength(3)
    expect(pos.find(p => p.ticker === 'VFV')).toMatchObject({ account: 'TFSA ••1', type: 'etf', accountType: 'tfsa' })
    expect(pos.find(p => p.isCash)).toMatchObject({ type: 'cash' })
  })
  it('converts with a rate, and leaves foreign holdings out (flagged) when there is none', () => {
    const noRate = summarize(pos, 'CAD', {})
    expect(noRate.value).toBe(10500)
    expect(noRate.missing).toEqual(['USD'])
    const s = summarize(pos, 'CAD', { USD: 1.4 })
    expect(s.value).toBeCloseTo(10000 + 2800 + 500)
    expect(s.cost).toBeCloseTo(8000 + 1500 * 1.4)
    expect(s.pl).toBeCloseTo(10000 + 2800 - (8000 + 2100))        // cash has no cost basis and is not part of P/L
    expect(s.plPct).toBeCloseTo(s.pl / s.cost)
    expect(s.cash).toBe(500)
    expect(toBase(5, 'USD', 'CAD', {})).toBeNull()
  })
  it('position P/L is null without a cost basis', () => {
    expect(plOf(pos[0])!.pct).toBeCloseTo(0.25)
    expect(plOf(pos.find(p => p.isCash)!)).toBeNull()
  })
})

describe('account balance vs itemised holdings (Wealthsimple does not list cash)', () => {
  it('adds the gap as an explicit cash line so the total matches the broker\'s balance', () => {
    const it2: InvestItem = { ...item, accounts: [{ ...item.accounts[0], balance: 18489 + 7536 }, { ...item.accounts[1], balance: 2000.4 }], holdings: [
      { accountId: 'tfsa', securityId: 'v', quantity: 100, price: 184.89, value: 18489, costBasis: 15000, currency: 'CAD', priceAsOf: null },
      { accountId: 'rrsp', securityId: 'a', quantity: 10, price: 200, value: 2000, costBasis: 1500, currency: 'USD', priceAsOf: null }] }
    const p = positions([it2])
    const gap = p.filter(x => x.residual)
    expect(gap).toHaveLength(1)                                   // RRSP: 0.4 difference is rounding noise, ignored
    expect(gap[0]).toMatchObject({ account: 'TFSA ••1', isCash: true, type: 'cash', value: 7536, qty: 0 })
    const total = summarize(p, 'CAD', { USD: 1 })
    expect(total.value).toBeCloseTo(18489 + 7536 + 2000)            // = the sum of the account balances (RRSP within tolerance)
    expect(total.cash).toBe(7536)
    expect(total.pl).toBeCloseTo(18489 - 15000 + 2000 - 1500)       // the cash line never affects gain/loss
  })
  it('does nothing when holdings already add up, when there are no holdings, or when holdings exceed the balance', () => {
    expect(positions([item]).some(x => x.residual)).toBe(false)
    expect(positions([{ ...item, holdings: [], accounts: [{ ...item.accounts[0], balance: 500 }] }])).toEqual([])
    expect(positions([{ ...item, accounts: [{ ...item.accounts[0], balance: 100 }, item.accounts[1]] }]).some(x => x.residual)).toBe(false)
  })
})

describe('live prices replace the broker price only when it is safe', () => {
  // NBIL: 1,000 shares, listed in USD, valued by the broker in CAD at 7.79 (as of 2026-11-09)
  const base = { ...positions([item])[0], key: 'k', ticker: 'NBIL', name: 'NBIL ETF', type: 'etf', currency: 'CAD', qty: 1000, price: 7.79, value: 7790, cost: 9000, priceAsOf: '2026-11-09', leveraged: true }
  const usd = { 'USD>CAD': 1.4 }
  const q = (price: number, over: Partial<{ live: boolean; asOf: string; currency: string; changePct: number | null }> = {}) =>
    ({ NBIL: { ok: true as const, quote: { price, currency: over.currency ?? 'USD', asOf: over.asOf ?? '2026-11-09T16:20:00.000Z', prevClose: 5, changePct: over.changePct ?? 8, source: 'finnhub' as const, live: over.live ?? true } } })

  it('converts a USD quote into the broker\'s currency and revalues the holding', () => {
    const { positions: [p], stats } = applyQuotes([base], q(5.6), usd)
    expect(p.price).toBeCloseTo(5.6 * 1.4)                       // 7.84 CAD
    expect(p.value).toBeCloseTo(1000 * 5.6 * 1.4)
    expect(p.brokerValue).toBe(7790)
    expect(p.live).toMatchObject({ source: 'finnhub', isLive: true, changePct: 8 })
    expect(plOf(p)!.pl).toBeCloseTo(7840 - 9000)                 // P/L follows the live value
    expect(stats).toMatchObject({ eligible: 1, priced: 1, live: 1, rejected: [] })
  })
  it('does not use a quote it cannot convert', () => {
    const { positions: [p], stats } = applyQuotes([base], q(5.6), {})
    expect(p.live).toBeUndefined(); expect(p.value).toBe(7790)
    expect(stats.rejected).toEqual([{ ticker: 'NBIL', reason: 'no_fx' }])
  })
  it('rejects a quote that is wildly off the broker price (wrong instrument / unit mix-up)', () => {
    expect(applyQuotes([base], q(40), usd).stats.rejected).toEqual([{ ticker: 'NBIL', reason: 'mismatch' }])      // 56 CAD vs 7.79
    expect(applyQuotes([base], q(0.5), usd).stats.rejected[0].reason).toBe('mismatch')
    expect(applyQuotes([base], q(5.6), usd).stats.rejected).toEqual([])
  })
  it('an end-of-day close is used only if it is newer than the broker price', () => {
    const eod = (asOf: string) => q(5.6, { live: false, asOf })
    expect(applyQuotes([base], eod('2026-11-06T21:00:00.000Z'), usd).stats.rejected).toEqual([{ ticker: 'NBIL', reason: 'older_than_broker' }])   // Friday close vs Monday broker price
    expect(applyQuotes([base], eod('2026-11-09T21:00:00.000Z'), usd).stats.rejected[0]?.reason).toBe('older_than_broker')                        // same day: broker wins
    expect(applyQuotes([base], eod('2026-11-10T21:00:00.000Z'), usd).stats.priced).toBe(1)
    expect(applyQuotes([base], q(5.6, { live: true, asOf: '2026-11-06T20:00:00.000Z' }), usd).stats.priced).toBe(1)   // a real-time source is trusted
  })
  it('never touches cash, options, residual cash or holdings without a quote; failures are reported', () => {
    const cash = { ...base, key: 'c', ticker: null, isCash: true, type: 'cash' }, opt = { ...base, key: 'o', ticker: 'NBIL261218C00012000', type: 'derivative' }
    const r = applyQuotes([cash, opt, { ...base, key: 'n', ticker: 'XYZ' }], { ...q(5.6), XYZ: { ok: false, reason: 'unsupported' } }, usd)
    expect(r.positions.every(p => !p.live)).toBe(true)
    expect(r.stats).toMatchObject({ eligible: 1, priced: 0, rejected: [{ ticker: 'XYZ', reason: 'unsupported' }] })
    expect(applyQuotes([base], null, usd).stats.priced).toBe(0)
  })
  it('same-currency quotes need no conversion (e.g. a TSX listing in a CAD account)', () => {
    const svr = { ...base, ticker: 'SVR', price: 24.05, value: 24050, qty: 1000 }
    const r = applyQuotes([svr], { SVR: { ok: true, quote: { price: 24.5, currency: 'CAD', asOf: '2026-11-10T21:00:00.000Z', prevClose: 24, changePct: 2, source: 'alphavantage', live: false } } }, {})
    expect(r.positions[0].value).toBeCloseTo(24500)
  })
})

describe('holdings labelled in the account currency but valued in USD (the Wealthsimple case)', () => {
  const usdSec = (id: string, ticker: string) => ({ id, name: ticker, ticker, type: 'etf', isCash: false, currency: 'USD', mic: 'XNAS', sector: null, industry: null })
  const acct = (balance: number) => ({ id: 'tfsa', name: 'TFSA', mask: '1', type: 'investment', subtype: 'tfsa', balance, currency: 'CAD' })
  const mk = (balance: number, holdings: { sec: string; value: number; ccy?: string }[]): InvestItem => ({
    id: 'ws', name: 'Wealthsimple', provider: 'plaid', status: 'ok', error: null, asOf: 1, accounts: [acct(balance)], txns: [], snapshots: [],
    securities: { a: usdSec('a', 'NBIL'), b: usdSec('b', 'MULL'), c: { ...usdSec('c', 'SVR'), currency: 'CAD', mic: 'XTSE' } },
    holdings: holdings.map(h => ({ accountId: 'tfsa', securityId: h.sec, quantity: 1, price: h.value, value: h.value, costBasis: h.value * 1.5, currency: h.ccy ?? 'CAD', priceAsOf: null })),
  })
  const market = { 'USD>CAD': 1.4103 }

  it('relabels USD holdings when balance = holdings x the market rate, so no phantom cash appears', () => {
    // real figures: itemised holdings 18,489.21 vs balance 26,025.75 (ratio 1.4076 = the USD/CAD rate Wealthsimple used)
    const item = mk(26025.75, [{ sec: 'a', value: 13936.31 }, { sec: 'b', value: 2005.08 }, { sec: 'a', value: 2547.82 }])
    const r = fixMislabelledCurrency([item], market)
    expect(r.items[0].holdings.every(h => h.currency === 'USD')).toBe(true)
    expect(r.fixed).toHaveLength(1)
    expect(r.implied.USD).toBeCloseTo(26025.75 / 18489.21, 4)
    const pos = positions(r.items, market)
    expect(pos.some(p => p.residual)).toBe(false)                                   // the 7.5K was currency, not cash
    expect(summarize(pos, 'CAD', r.implied).value).toBeCloseTo(26025.75)              // reproduces the broker's own balance exactly
    expect(summarize(pos, 'CAD', r.implied).pl).toBeCloseTo((18489.21 - 18489.21 * 1.5) * r.implied.USD)   // P/L percent is unchanged, amounts are now in the right currency
  })
  it('leaves a genuine CAD account with real cash alone (the balance does not fit a currency conversion)', () => {
    const item = mk(18489.21 + 7536.54, [{ sec: 'c', value: 18489.21 }])             // CAD-listed holdings + 7.5K cash
    const r = fixMislabelledCurrency([item], market)
    expect(r.fixed).toHaveLength(0)
    expect(positions(r.items, market).find(p => p.residual)!.value).toBeCloseTo(7536.54)
  })
  it('does not relabel when the numbers do not fit, when there is no market rate, or when already labelled USD', () => {
    expect(fixMislabelledCurrency([mk(21000, [{ sec: 'a', value: 18489.21 }])], market).fixed).toHaveLength(0)    // implied 1.136: not the market rate
    expect(fixMislabelledCurrency([mk(26025.75, [{ sec: 'a', value: 18489.21 }])], {}).fixed).toHaveLength(0)
    expect(fixMislabelledCurrency([mk(26025.75, [{ sec: 'a', value: 18489.21, ccy: 'USD' }])], market).fixed).toHaveLength(0)
  })
  it('mixed accounts: CAD-listed holdings stay CAD, USD ones are relabelled, the implied rate uses the balance minus the CAD part', () => {
    const item = mk(1000 + 1000 * 1.4076, [{ sec: 'c', value: 1000 }, { sec: 'a', value: 1000 }])
    const r = fixMislabelledCurrency([item], market)
    expect(r.items[0].holdings.map(h => h.currency)).toEqual(['CAD', 'USD'])
    expect(r.implied.USD).toBeCloseTo(1.4076)
    expect(positions(r.items, market).some(p => p.residual)).toBe(false)
  })
})

describe('leveraged funds and options', () => {
  it('detects leveraged funds by name and parses option expiries', () => {
    for (const n of ['GraniteShares 2x Long MU Daily ETF', 'Direxion Daily Semiconductor Bull 3X Shares', 'Leverage Shares 2X Long AAOI Daily ETF', 'Defiance Daily Target 2X Long RKLB ETF']) expect(isLeveraged(n)).toBe(true)
    for (const n of ['Vanguard S&P 500 Index ETF', 'Daily Journal Corporation', 'iShares Core Equity ETF Portfolio', 'Apple Inc.']) expect(isLeveraged(n)).toBe(false)
    expect(optionExpiry('SOXL 12/18/26 100.00 Call')).toBe('2026-12-18')
    expect(optionExpiry('Apple Inc.')).toBeNull()
  })
  const mk = (over: Partial<ReturnType<typeof positions>[number]>, v: number) => ({ ...positions([item])[0], key: Math.random().toString(), ticker: String(over.ticker ?? 'T'), name: 'Some Fund', type: 'etf', value: v, currency: 'CAD', cost: null, ...over })
  it('does not call a leveraged single-company ETF "diversified": it is flagged high, and ranks the whole portfolio High', () => {
    const lev = [mk({ ticker: 'MULL', name: 'GraniteShares 2x Long MU Daily ETF', leveraged: true }, 6000), mk({ ticker: 'RKLX', name: 'Daily Target 2X Long RKLB ETF', leveraged: true }, 3000), mk({ ticker: 'VFV', name: 'Vanguard S&P 500', leveraged: false }, 1000)]
    const r = assess(lev, 'CAD', {})
    expect(r.factors.find(f => f.label === 'Leveraged funds')).toMatchObject({ level: 'high', points: 3 })
    expect(r.factors.find(f => f.label === 'Largest holding')!.detail).not.toContain('fund, which already')
    expect(r.factors.find(f => f.label === 'Diversification')!.level).not.toBe('low')
    expect(r.level).toBe('High')
    expect(allocation(lev, 'CAD', {}, 'type').map(a => a.name)).toContain('Leveraged funds')
  })
  it('flags options, with the nearest expiry', () => {
    const o = [mk({ ticker: 'X', name: 'Some Co', type: 'equity', leveraged: false }, 9000), mk({ ticker: 'XC', name: 'SOXL 12/18/26 100.00 Call', type: 'derivative', leveraged: false }, 1000)]
    const f = assess(o, 'CAD', {}).factors.find(x => x.label === 'Options')!
    expect(f.points).toBe(2)
    expect(f.detail).toContain('2026-12-18')
  })
})

describe('allocation, concentration and risk', () => {
  it('allocates by several views, summing to 100%', () => {
    for (const by of ['holding', 'account', 'type', 'currency', 'sector'] as const) {
      const a = allocation(pos, 'CAD', { USD: 1.4 }, by)
      expect(a.reduce((x, y) => x + y.pct, 0)).toBeCloseTo(1)
    }
    expect(allocation(pos, 'CAD', { USD: 1.4 }, 'type').map(a => a.name)).toEqual(['ETFs', 'Stocks', 'Cash'])
    expect(allocation(pos, 'CAD', { USD: 1.4 }, 'currency').find(a => a.name === 'USD')!.pct).toBeCloseTo(2800 / 13300)
  })
  it('measures concentration among invested holdings only', () => {
    const c = concentration(pos, 'CAD', { USD: 1.4 })
    expect(c.n).toBe(2)
    expect(c.top1).toMatchObject({ name: 'VFV' })
    expect(c.top1!.pct).toBeCloseTo(10000 / 12800)
    expect(c.hhi).toBeCloseTo((10000 / 12800) ** 2 + (2800 / 12800) ** 2)
    expect(c.singleStocks).toBeCloseTo(2800 / 12800)
  })
  it('explains its score: a stock-heavy portfolio is flagged; a fund-heavy one is judged more gently', () => {
    const r = assess(pos, 'CAD', { USD: 1.4 })                 // 78% in one broad ETF + 22% Apple
    expect(r.level).toBe('Moderate')
    const largest = r.factors.find(f => f.label === 'Largest holding')!
    expect(largest.level).toBe('medium')
    expect(largest.detail).toContain('fund')
    expect(r.score).toBe(r.factors.reduce((a, f) => a + f.points, 0))
    // the same weight in a single company stock is high risk
    const stocky = pos.map(p => (p.ticker === 'VFV' ? { ...p, type: 'equity', name: 'Some Co', ticker: 'SOME' } : p))
    const rs = assess(stocky, 'CAD', { USD: 1.4 })
    expect(rs.level).toBe('High')
    expect(rs.factors.find(f => f.label === 'Largest holding')!.level).toBe('high')
    const many = Array.from({ length: 10 }, (_, i) => ({ ...pos[0], key: 'k' + i, ticker: 'T' + i, name: 'T' + i, value: 1000, type: 'equity' }))
    expect(assess(many, 'CAD', {}).factors.find(f => f.label === 'Diversification')!.level).toBe('low')
    expect(assess([], 'CAD', {}).level).toBe('Unknown')
  })
  it('adds volatility, drawdown and beta factors when price history exists', () => {
    const r = assess(pos, 'CAD', { USD: 1.4 }, { vol: 0.3, maxDrawdown: -0.3, beta: 1.5, coverage: 0.9 })
    expect(r.factors.map(f => f.label)).toEqual(expect.arrayContaining(['Volatility', 'Worst drop', 'Market sensitivity (beta)']))
    expect(r.level).toBe('High')
  })
})

describe('transactions, returns and patterns', () => {
  const tx = (date: string, type: string, subtype: string, amount: number, extra: Partial<InvTxn> = {}): InvTxn => ({ id: date + type + amount, accountId: 'tfsa', securityId: null, date, name: '', type, subtype, quantity: 0, price: 0, amount, fees: 0, currency: 'CAD', ...extra })
  it('classifies Plaid transactions', () => {
    expect(classify({ type: 'buy', subtype: 'buy', amount: 100 })).toBe('buy')
    expect(classify({ type: 'sell', subtype: 'sell', amount: -100 })).toBe('sell')
    expect(classify({ type: 'cash', subtype: 'dividend', amount: -5 })).toBe('dividend')
    expect(classify({ type: 'cash', subtype: 'deposit', amount: -500 })).toBe('contribution')
    expect(classify({ type: 'cash', subtype: 'withdrawal', amount: 200 })).toBe('withdrawal')
    expect(classify({ type: 'transfer', subtype: 'transfer', amount: -300 })).toBe('contribution')
    expect(classify({ type: 'transfer', subtype: 'transfer', amount: 300 })).toBe('withdrawal')
    expect(classify({ type: 'fee', subtype: 'account fee', amount: 4 })).toBe('fee')
  })
  it('XIRR matches known answers', () => {
    expect(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 1100 }])!).toBeCloseTo(0.10, 2)
    expect(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2026-01-01', amount: 900 }])!).toBeCloseTo(-0.10, 2)
    expect(xirr([{ date: '2025-01-01', amount: -1000 }, { date: '2025-07-01', amount: -1000 }, { date: '2026-01-01', amount: 2200 }])!).toBeGreaterThan(0.1)
    expect(xirr([{ date: '2025-01-01', amount: -1000 }])).toBeNull()
  })
  it('computes net contributions, gain and an annualised return (only with enough history)', () => {
    const txns = [tx('2025-01-01', 'cash', 'deposit', -1000), tx('2025-07-01', 'cash', 'deposit', -1000), tx('2025-09-01', 'cash', 'withdrawal', 200), tx('2025-02-01', 'buy', 'buy', 900)]
    const r = returns(txns, 2200, '2026-01-01', 'CAD', {})
    expect(r.netContributed).toBe(1800)
    expect(r.gain).toBe(400)
    expect(r.gainPct).toBeCloseTo(400 / 1800)
    expect(r.xirr).not.toBeNull()
    expect(r.since).toBe('2025-01-01')
    expect(returns(txns, 2200, '2025-02-01', 'CAD', {}).xirr).toBeNull()        // < 90 days: annualising would mislead
    expect(r.reliable).toBe(true)
    // value far above visible deposits = older deposits are missing: not reliable
    const partial = returns([tx('2026-06-01', 'cash', 'deposit', -1000)], 9000, '2026-11-09', 'CAD', {})
    expect(partial.reliable).toBe(false)
    expect(returns([], 500, '2026-11-09', 'CAD', {}).reliable).toBe(false)
  })
  it('summarises monthly flows and ignores foreign amounts without a rate', () => {
    const txns = [tx('2026-01-03', 'cash', 'deposit', -500), tx('2026-01-04', 'buy', 'buy', 480), tx('2026-01-20', 'cash', 'dividend', -12), tx('2026-02-03', 'cash', 'deposit', -500, { currency: 'USD' })]
    expect(monthlyFlows(txns, 'CAD', {})).toEqual([{ month: '2026-01', contributions: 500, withdrawals: 0, buys: 480, income: 12 }])
    expect(monthlyFlows(txns, 'CAD', { USD: 1.4 })[1]).toMatchObject({ month: '2026-02', contributions: 700 })
  })
  it('measures how regular the investing is', () => {
    const txns = ['2026-06', '2026-07', '2026-08', '2026-10', '2026-11'].flatMap(m => [tx(`${m}-03`, 'cash', 'deposit', -500), tx(`${m}-04`, 'buy', 'buy', 500)])
    const d = dcaStats(txns, 'CAD', {}, '2026-11-09')
    expect(d.months).toBe(6)
    expect(d.monthsWithContribution).toBe(5)
    expect(d.consistency).toBeCloseTo(5 / 6)
    expect(d.streak).toBe(2)                                         // Oct + Nov; September was missed
    expect(d.avgContribution).toBe(500)
    expect(d.lastBuy).toBe('2026-11-04')
  })
  it('turns snapshots into a value series, skipping days with an unconvertible currency', () => {
    const s: InvSnapshot[] = [{ date: '2026-11-01', total: { CAD: 100 }, accounts: {} }, { date: '2026-11-02', total: { CAD: 100, USD: 10 }, accounts: {} }]
    expect(valueSeries(s, 'CAD', {})).toEqual([{ date: '2026-11-01', value: 100 }])
    expect(valueSeries(s, 'CAD', { USD: 2 })).toEqual([{ date: '2026-11-01', value: 100 }, { date: '2026-11-02', value: 120 }])
  })
})

describe('merging value history across accounts', () => {
  it('carries each connection\'s last value forward on days it has no snapshot', () => {
    const a: InvSnapshot[] = [{ date: '2026-11-01', total: { CAD: 100 }, accounts: { a1: 100 } }, { date: '2026-11-03', total: { CAD: 110 }, accounts: { a1: 110 } }]
    const b: InvSnapshot[] = [{ date: '2026-11-02', total: { CAD: 50, USD: 5 }, accounts: { b1: 50 } }]
    const m = mergeSnapshots([a, b])
    expect(m.map(x => x.date)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03'])
    expect(m[0].total).toEqual({ CAD: 100 })                      // b not started yet
    expect(m[1].total).toEqual({ CAD: 150, USD: 5 })              // a carried forward
    expect(m[2].total).toEqual({ CAD: 160, USD: 5 })              // b carried forward
    expect(mergeSnapshots([])).toEqual([])
  })
})

describe('returns without full deposit history', () => {
  const tx = (date: string, amount: number): InvTxn => ({ id: date + amount, accountId: 'a', securityId: null, date, name: '', type: 'cash', subtype: amount < 0 ? 'deposit' : 'withdrawal', quantity: 0, price: 0, amount, fees: 0, currency: 'CAD' })
  it('tracked return: pure growth with no flows', () => {
    const r = trackedReturn([{ date: '2026-11-01', value: 1000 }, { date: '2026-11-11', value: 1100 }], [], 'CAD', {})!
    expect(r).toMatchObject({ since: '2026-11-01', days: 10, startValue: 1000, endValue: 1100, netFlows: 0 })
    expect(r.ret).toBeCloseTo(0.10)
  })
  it('tracked return: a deposit is not counted as performance (modified Dietz)', () => {
    // 1000 -> 2100 after depositing 1000 on the midpoint: the investments earned 100 on ~1500 average capital
    const r = trackedReturn([{ date: '2026-11-01', value: 1000 }, { date: '2026-11-11', value: 2100 }], [tx('2026-11-06', -1000)], 'CAD', {})!
    expect(r.netFlows).toBe(1000)
    expect(r.ret).toBeCloseTo(100 / 1500)
    // a withdrawal is not a loss
    const w = trackedReturn([{ date: '2026-11-01', value: 1000 }, { date: '2026-11-11', value: 600 }], [tx('2026-11-06', 400)], 'CAD', {})!
    expect(w.netFlows).toBe(-400)
    expect(w.ret!).toBeCloseTo(0, 1)
  })
  it('tracked return: needs two different days, ignores flows outside the window', () => {
    expect(trackedReturn([{ date: '2026-11-09', value: 5 }], [], 'CAD', {})).toBeNull()
    expect(trackedReturn([{ date: '2026-11-09', value: 5 }, { date: '2026-11-09', value: 6 }], [], 'CAD', {})).toBeNull()
    const r = trackedReturn([{ date: '2026-11-10', value: 1000 }, { date: '2026-11-20', value: 1000 }], [tx('2026-11-01', -5000)], 'CAD', {})!
    expect(r.netFlows).toBe(0)
  })
  it('manual net deposits: gain over what the user says they put in, only for accounts they filled in', () => {
    const rows = [{ id: 'tfsa', value: 26025.75 }, { id: 'rrsp', value: 382.78 }, { id: 'fhsa', value: 0 }]
    const r = manualReturn(rows, { tfsa: 30000, rrsp: 1500 })!
    expect(r).toMatchObject({ accounts: 3, entered: 2, netDeposits: 31500 })
    expect(r.gain).toBeCloseTo(26025.75 + 382.78 - 31500)
    expect(r.gainPct!).toBeCloseTo((26408.53 - 31500) / 31500)
    expect(manualReturn(rows, {})).toBeNull()
    expect(manualReturn(rows, { tfsa: NaN, rrsp: -5 })).toBeNull()                        // ignores invalid entries
    expect(manualReturn(rows, { fhsa: 0 })!.gainPct).toBeNull()                           // nothing deposited: no percentage
  })
})

describe('news sentiment (headline word score)', () => {
  it('scores headlines', () => {
    expect(scoreHeadline('Apple shares surge to record high after strong earnings beat')).toBeGreaterThan(0.5)
    expect(scoreHeadline('Stocks plunge as recession fears grow; analysts downgrade')).toBeLessThan(-0.5)
    expect(scoreHeadline('Company announces quarterly meeting date')).toBe(0)
    expect(scoreHeadline('Shares rise despite risk warnings')).toBeCloseTo(-1 / 3 + 0, 0)   // 1 positive, 2 negative words
  })
  it('weights recent news more and handles no news', () => {
    const now = Date.parse('2026-11-09T12:00:00Z')
    const h = (title: string, daysAgo: number) => ({ title, url: 'u', source: 's', published: new Date(now - daysAgo * 864e5).toISOString() })
    expect(summarizeSentiment([], now).label).toBe('No news')
    const s = summarizeSentiment([h('Shares surge on strong results', 1), h('Stock plunges after downgrade', 20)], now)
    expect(s.label).toBe('Positive')
    expect(s.positive).toBe(1); expect(s.negative).toBe(1)
    expect(summarizeSentiment([h('Shares plunge on lawsuit', 1)], now).label).toBe('Negative')
  })
})

describe('stock splits in unadjusted prices', () => {
  const mkSeries = (closes: number[]) => closes.map((close, i) => ({ date: new Date(Date.UTC(2026, 5, 1) + i * 864e5).toISOString().slice(0, 10), close }))
  it('turns a 30-for-1 split (a fake -97% day) into a continuous series', () => {
    const raw = mkSeries([800, 820, 1030, 35, 36, 34, 37])            // 1030 -> 35 overnight is a split, not a crash
    const { points, splits } = adjustSplits(raw)
    expect(splits).toEqual([{ date: raw[3].date, factor: 30 }])
    expect(points[2].close).toBeCloseTo(1030 / 30)                    // earlier prices are rescaled to post-split shares
    expect(points[3].close).toBe(35)
    expect(Math.max(...dailyReturns(points).map(r => Math.abs(r.r)))).toBeLessThan(0.3)   // the largest remaining move is a genuine +25.6% day
    expect(maxDrawdown(adjustSplits(mkSeries([...raw.map(p => p.close), ...Array(20).fill(36)])).points)!).toBeGreaterThan(-0.15)
    expect(maxDrawdown(mkSeries([...raw.map(p => p.close), ...Array(20).fill(36)]))!).toBeLessThan(-0.95)   // unadjusted: looks like a 97% crash
  })
  it('handles 2-for-1 and reverse splits', () => {
    expect(adjustSplits(mkSeries([100, 102, 50, 51])).splits).toEqual([{ date: '2026-06-03', factor: 2 }])
    const rev = adjustSplits(mkSeries([4, 4.2, 40, 41]))
    expect(rev.splits[0].factor).toBeCloseTo(0.1)
    expect(rev.points[0].close).toBeCloseTo(40)
  })
  it('leaves genuine big moves and normal series alone', () => {
    const s = mkSeries([10, 14, 9.4, 12, 16.4, 11, 7.2, 9])           // +40%, -33%, +28%, +37%, -33%, -35%, +25%
    expect(adjustSplits(s).splits).toEqual([])
    expect(adjustSplits(s).points).toEqual(s)
    expect(adjustSplits(mkSeries([100, 60, 58])).splits).toEqual([])  // -40% is not a split ratio
    expect(adjustSplits([]).points).toEqual([])
  })
  it('handles two splits in one series', () => {
    const { points, splits } = adjustSplits(mkSeries([400, 410, 100, 101, 50.5, 51]))   // 4-for-1 then 2-for-1
    expect(splits.map(x => x.factor)).toEqual([4, 2])
    expect(points[0].close).toBeCloseTo(400 / 8)
  })
})

describe('price-based risk', () => {
  const series = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1) + i * 864e5).toISOString().slice(0, 10), close: f(i) }))
  it('computes volatility, drawdown, momentum', () => {
    const flat = series(60, () => 100)
    expect(annualVol(flat)).toBe(0)
    const zig = series(60, i => (i % 2 ? 101 : 100))
    expect(annualVol(zig)!).toBeGreaterThan(0.1)
    expect(maxDrawdown(series(60, i => (i < 30 ? 100 + i : 130 - (i - 30))))!).toBeCloseTo(29 / 129 * -1 , 2)
    expect(maxDrawdown(series(10, () => 1))).toBeNull()                      // too little data to say
    expect(momentum(series(60, i => 100 + i), 30)!).toBeCloseTo(159 / 129 - 1, 3)
  })
  it('beta is ~2 for an asset that moves twice as much as the benchmark', () => {
    const bench = series(80, i => 100 * (1 + 0.01 * Math.sin(i / 3)) ** 1 + i * 0.1)
    const b = dailyReturns(bench)
    let lvl = 100
    const asset = [{ date: bench[0].date, close: lvl }, ...b.map(x => ({ date: x.date, close: (lvl *= 1 + 2 * x.r) }))]
    expect(beta(asset, bench)!).toBeCloseTo(2, 1)
  })
  it('combines holdings by weight and reports how much of the portfolio had price history', () => {
    const a = series(60, i => 100 + i * 0.2 + (i % 2)), c = series(60, i => 50 + Math.sin(i))
    const r = priceRisk([{ weight: 0.6, points: a }, { weight: 0.3, points: c }, { weight: 0.1, points: [] }], null)!
    expect(r.coverage).toBeCloseTo(0.9)
    expect(r.vol).toBeGreaterThan(0)
    expect(r.beta).toBeNull()
    expect(priceRisk([{ weight: 1, points: [] }], null)).toBeNull()
  })
})
