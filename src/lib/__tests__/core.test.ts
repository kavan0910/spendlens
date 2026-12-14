import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { categorize, merchantOf, payeeOf } from '../categorize'
import { dailyStats, monthly, paceSeries, partialMonths, recurring, savingsRateSeries, summarize, type MonthRow } from '../analytics'
import { parseAmount, parseDate, parseFile } from '../parse'
import type { Txn } from '../types'

const tx = (date: string, description: string, amount: number): Txn =>
  ({ id: date + description + amount, date, description, amount, category: categorize(description, amount), source: 't' })

describe('categorize', () => {
  it('does not match keywords inside other words', () => {
    expect(categorize('TRANSFER TO CURRENT ACCOUNT', -100)).toBe('Transfers')
    expect(categorize('COFFEE HOUSE', -100)).toBe('Dining')
    expect(categorize('PARENTAL SUPPORT', -100)).not.toBe('Housing')
    expect(categorize('WIRELESS MOUSE STORE', -100)).not.toBe('Transfers')
  })
  it('handles known merchants', () => {
    expect(categorize('SWIGGY ORDER', -500)).toBe('Dining')
    expect(categorize('ZERODHA SIP', -10000)).toBe('Investments')
    expect(categorize('SALARY ACME', 85000)).toBe('Salary')
    expect(categorize('CREDIT CARD PAYMENT', -20000)).toBe('Credit Card Payments')
    expect(categorize('AMEX BILL PYMT', -500)).toBe('Credit Card Payments')
    expect(categorize('PAYMENT RECEIVED - THANK YOU', 500)).toBe('Transfers')
  })
})

describe('accounting', () => {
  const data = [
    tx('2026-01-01', 'SALARY ACME', 100000),
    tx('2026-01-05', 'RENT LANDLORD', -30000),
    tx('2026-01-09', 'ZERODHA SIP', -10000),
    tx('2026-01-10', 'AMAZON PURCHASE', -5000),
    tx('2026-01-20', 'AMAZON REFUND', 2000),
    tx('2026-01-25', 'TRANSFER TO SAVINGS', -15000),
  ]
  const s = summarize(data)
  it('refunds reduce spending instead of inflating income', () => {
    expect(s.income).toBe(100000)
    expect(s.spend).toBe(33000)
    expect(s.refunds).toBe(2000)
  })
  it('investments are saving, transfers are ignored', () => {
    expect(s.invested).toBe(10000)
    expect(s.saved).toBe(67000)
    expect(s.rate).toBeCloseTo(0.67)
  })
  it('monthly rows agree with the summary', () => {
    const m = monthly(data)
    expect(m).toHaveLength(1)
    expect(m[0].expenses).toBe(s.spend)
    expect(m[0].income).toBe(s.income)
  })
})

describe('partial months & recurring', () => {
  it('flags statement edges that do not cover the month', () => {
    const p = partialMonths([tx('2026-01-18', 'A', -1), tx('2026-02-15', 'B', -1), tx('2026-03-31', 'C', -1)])
    expect(p.has('2026-01')).toBe(true)
    expect(p.has('2026-03')).toBe(false)
  })
  it('detects monthly subscriptions but not frequent purchases', () => {
    const rows = [
      tx('2026-01-05', 'NETFLIX', -649), tx('2026-02-05', 'NETFLIX', -649), tx('2026-03-05', 'NETFLIX', -649),
      tx('2026-01-03', 'UBER TRIP', -300), tx('2026-01-09', 'UBER TRIP', -300), tx('2026-01-15', 'UBER TRIP', -300),
      tx('2026-01-21', 'UBER TRIP', -300), tx('2026-02-02', 'UBER TRIP', -300), tx('2026-02-09', 'UBER TRIP', -300),
    ]
    const names = recurring(rows).map(r => r.name)
    expect(names).toContain('Netflix')
    expect(names).not.toContain('Uber Trip')
  })
})

describe('parsing', () => {
  it('parses amounts', () => {
    expect(parseAmount('1,234.56')).toBe(1234.56)
    expect(parseAmount('1.234,56')).toBe(1234.56)
    expect(parseAmount('(500.00)')).toBe(-500)
    expect(parseAmount('2,500.00 Dr')).toBe(-2500)
  })
  it('parses day-first and ISO dates', () => {
    expect(parseDate('03/02/2026', true)).toBe('2026-02-03')
    expect(parseDate('03/02/2026', false)).toBe('2026-03-02')
    expect(parseDate('2026-02-03', true)).toBe('2026-02-03')
    expect(parseDate('3 Feb 2026', true)).toBe('2026-02-03')
  })
  it('imports the sample statement and reconciles every row with the running balance', async () => {
    const csv = readFileSync('public/sample-statement.csv', 'utf8')
    const { txns, report } = await parseFile(new File([csv], 'sample.csv'))
    expect(report.rows).toBe(txns.length)
    expect(report.skipped).toBe(0)
    expect(report.checked).toBe(report.rows - 1)
    expect(report.matched).toBe(report.checked)
  })
})

describe('e-Transfer payees', () => {
  it('each person gets their own merchant key (so rules are per payee)', () => {
    expect(merchantOf('Interac e-Transfer sent to Remitly')).toBe('E-Transfer Remitly')
    expect(merchantOf('Interac e-Transfer sent to REMITLY CANAD')).toBe('E-Transfer Remitly Canad')
    expect(merchantOf('Interac e-Transfer received from ALEXSAM')).toBe('E-Transfer Alexsam')
    expect(merchantOf('Interac e-Transfer sent to alexbank')).not.toBe(merchantOf('Interac e-Transfer sent to jamie lee'))
    expect(payeeOf('NETFLIX.COM')).toBeNull()
    expect(merchantOf('NETFLIX.COM')).toBe('Netflix.Com')
    expect(merchantOf('Auto-withdrawal by AMEX BILL PYMT')).not.toBe(merchantOf('Auto-withdrawal by WS Investments'))
  })
  it('sent and received with the same name share a key (they net out)', () => {
    expect(merchantOf('Interac e-Transfer sent to Sam')).toBe(merchantOf('Interac e-Transfer received from sam'))
  })
})

describe('savings rate chart', () => {
  const row = (month: string, income: number, expenses: number, partial = false): MonthRow => ({ month, income, expenses, invested: 0, net: income - expenses, rate: income > 0 ? (income - expenses) / income : 0, partial })
  it('leaves out a month with no income yet instead of plotting -35,000%', () => {
    const { points, notes } = savingsRateSeries([row('2026-09', 4000, 3000), row('2026-10', 4200, 3600), row('2026-11', 1, 245, true)])
    expect(points.map(p => p.rate)).toEqual([25, 14, null])
    expect(points[2].status).toBe('no_income')
    expect(notes[0]).toContain('still in progress')
  })
  it('caps rates above 100% (net-negative spending) and keeps the true value for tooltips', () => {
    const { points, notes } = savingsRateSeries([row('2026-03', 4100, 3150), row('2026-04', 4200, -1316), row('2026-05', 4000, 3800)])
    expect(points[1]).toMatchObject({ rate: 100, raw: 131, status: 'capped_high' })
    expect(notes[0]).toContain('more than you spent')
  })
  it('caps very negative months, and treats a normal overspend as a normal point', () => {
    const { points } = savingsRateSeries([row('a', 4000, 3000), row('b', 4000, 4200), row('c', 4000, 9000)])
    expect(points.map(p => p.rate)).toEqual([25, -5, -50])
    expect(points[1].status).toBe('ok')
    expect(points[2]).toMatchObject({ raw: -125, status: 'capped_low' })
  })
  it('scales the "too little income" threshold to the person (a quarter of a typical month), and handles empty input', () => {
    expect(savingsRateSeries([row('a', 400, 300), row('b', 450, 300), row('c', 90, 10)]).points[2].status).toBe('no_income')   // 90 < max(100, 25% of 400)
    expect(savingsRateSeries([row('a', 6000, 3000), row('b', 6000, 3000), row('c', 1200, 600)]).points[2].status).toBe('no_income')   // 1,200 < a quarter of a 6,000 month
    expect(savingsRateSeries([row('a', 6000, 3000), row('b', 6000, 3000), row('c', 1600, 800)]).points[2]).toMatchObject({ rate: 50, status: 'ok' })
    expect(savingsRateSeries([]).points).toEqual([])
  })
})

describe('spending pace', () => {
  const t = (date: string, amount: number, d = 'SHOP') => tx(date, d, amount)
  const data = [t('2026-10-02', -1000, 'RENT'), t('2026-10-10', -200), t('2026-10-20', -300), t('2026-10-28', 150, 'AMAZON REFUND'),
                t('2026-11-02', -1000, 'RENT'), t('2026-11-05', -120), t('2026-11-07', 40, 'AMAZON REFUND')]
  it('counts refunds like the rest of the dashboard (net spending), and runs the current month to today, not to the last purchase', () => {
    const r = paceSeries(data, '2026-11', '2026-10', '2026-11-09')
    expect(r.day).toBe(9)
    expect(r.spent).toBe(1000 + 120 - 40)                              // the refund lowers it
    expect(r.rows.find(x => x.day === 9)!.cur).toBe(1080)              // flat from the last purchase through today
    expect(r.rows.find(x => x.day === 10)!.cur).toBeUndefined()        // nothing for the future
    expect(r.rows.find(x => x.day === 31)!.prev).toBe(1000 + 200 + 300 - 150)   // last month runs to its end, net of its refund
  })
  it('compares with the same day last month and projects the finish from last month\'s remaining days', () => {
    const r = paceSeries(data, '2026-11', '2026-10', '2026-11-09')
    expect(r.prevSameDay).toBe(1000 + 0)                               // by Oct 9: only the rent
    expect(r.prevTotal).toBe(1350)
    expect(r.finishAtPrevPace).toBe(1080 + (1350 - 1000))
    expect(r.isCurrent).toBe(true)
  })
  it('a finished month has no projection and runs to its last day; no previous month is fine', () => {
    const r = paceSeries(data, '2026-10', null, '2026-11-09')
    expect(r).toMatchObject({ day: 31, isCurrent: false, finishAtPrevPace: null, prevSameDay: null, spent: 1350 })
    expect(paceSeries(data, '2026-12', '2026-11', '2026-11-09').day).toBe(0)
  })
})

describe('daily spending summary', () => {
  it('summarises totals, the biggest day, quiet days and unusually big days', () => {
    const s = dailyStats([{ date: 'a', value: 0 }, { date: 'b', value: 20 }, { date: 'c', value: 25 }, { date: 'd', value: 30 }, { date: 'e', value: 1000 }])
    expect(s).toMatchObject({ total: 1075, days: 5, noSpendDays: 1, bigDays: 1, peak: { date: 'e', value: 1000 } })
    expect(s.median).toBe(25)
    expect(s.avg).toBe(215)
    expect(dailyStats([])).toMatchObject({ total: 0, avg: 0, peak: null })
  })
})
