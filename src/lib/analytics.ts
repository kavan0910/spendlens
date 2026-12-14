import type { Txn } from './types'
import { kindOf, merchantOf } from './categorize'

/*
 * Accounting rules (single source of truth for every number on the dashboard):
 *  - Income      = positive amounts in an income category (Salary, Other Income).
 *  - Spending    = negative amounts in expense categories, NET of refunds
 *                  (a positive amount in an expense category reduces that category).
 *  - Invested    = categories of kind "saving" (e.g. Investments), net of redemptions. It is saving, not spending.
 *  - Transfers   = money moved between your own accounts.
 *                  Never counted anywhere, to avoid double counting.
 *                  A bank row that a Splitwise row replaces (`covered`) is treated the same way, and so is
 *                  a card bill payment whose card is connected (`cardPaid`): that card's purchases are the spending.
 *                  A bill payment for a card that is not connected counts as spending (Credit Card Payments).
 *  - Saved       = Income − Spending (so money put into investments counts as saved).
 */
export const isTransfer = (t: Txn) => !!t.covered || (!!t.cardPaid && t.category === 'Credit Card Payments') || kindOf(t.category) === 'transfer'
export const isInvest = (t: Txn) => !t.covered && kindOf(t.category) === 'saving'
export const isIncome = (t: Txn) => !t.covered && t.amount > 0 && kindOf(t.category) === 'income'
export const isRefund = (t: Txn) => t.amount > 0 && !isIncome(t) && !isTransfer(t) && !isInvest(t)
export const spendOf = (t: Txn) => (isTransfer(t) || isInvest(t) || isIncome(t) ? 0 : -t.amount)
export const investOf = (t: Txn) => (isInvest(t) ? -t.amount : 0)

export const monthOf = (d: string) => d.slice(0, 7)

export interface Summary { income: number; spend: number; invested: number; saved: number; rate: number; refunds: number }
export function summarize(txns: Txn[]): Summary {
  let income = 0, spend = 0, invested = 0, refunds = 0
  for (const t of txns) {
    if (isIncome(t)) income += t.amount
    else { spend += spendOf(t); invested += investOf(t); if (isRefund(t)) refunds += t.amount }
  }
  const saved = income - spend
  return { income, spend, invested, saved, rate: income > 0 ? saved / income : 0, refunds }
}

export interface MonthRow { month: string; income: number; expenses: number; invested: number; net: number; rate: number; partial: boolean }

/** First/last month of a statement are "partial" when the data doesn't reach the month's edges. */
export function partialMonths(txns: Txn[]): Set<string> {
  const out = new Set<string>()
  if (!txns.length) return out
  const dates = txns.map(t => t.date).sort()
  const first = dates[0], last = dates[dates.length - 1]
  const dim = (m: string) => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate()
  const fm = monthOf(first), lm = monthOf(last)
  if (+first.slice(8) > 7) out.add(fm)
  if (+last.slice(8) < dim(lm) - 7) out.add(lm)
  return out
}

export function monthly(txns: Txn[]): MonthRow[] {
  const partial = partialMonths(txns)
  const m = new Map<string, MonthRow>()
  for (const t of txns) {
    if (isTransfer(t)) continue
    const k = monthOf(t.date)
    const r = m.get(k) ?? { month: k, income: 0, expenses: 0, invested: 0, net: 0, rate: 0, partial: partial.has(k) }
    if (isIncome(t)) r.income += t.amount
    else { r.expenses += spendOf(t); r.invested += investOf(t) }
    m.set(k, r)
  }
  return [...m.values()].sort((a, b) => a.month.localeCompare(b.month)).map(r => ({
    ...r, net: r.income - r.expenses, rate: r.income > 0 ? (r.income - r.expenses) / r.income : 0,
  }))
}

export interface RatePoint { month: string; rate: number | null; raw: number | null; status: 'ok' | 'no_income' | 'capped_high' | 'capped_low' }

/**
 * Savings rate per month, only where one means something.
 *  - A month with (almost) no income so far, e.g. the current month before payday, would give a rate like -35,000%: left out.
 *  - Spending can be net-negative (refunds / money received exceeding what was spent), giving a rate over 100%: capped at 100%.
 * `rate` is what to plot; `raw` is the true figure for tooltips.
 */
export function savingsRateSeries(months: MonthRow[], floor = -50, ceiling = 100): { points: RatePoint[]; notes: string[] } {
  const inc = months.filter(m => m.income > 0).map(m => m.income).sort((a, b) => a - b)
  const median = inc.length ? inc[Math.floor((inc.length - 1) / 2)] : 0
  const minIncome = Math.max(100, median * 0.25)
  const notes: string[] = []
  const points = months.map((m): RatePoint => {
    if (m.income < minIncome) {
      if (m.income > 0 || m.expenses > 0) notes.push(`${fmtMonth(m.month)} isn't shown: income so far is too small to work out a rate${m.partial ? ' (the month is still in progress)' : ''}.`)
      return { month: m.month, rate: null, raw: null, status: 'no_income' }
    }
    const raw = Math.round(m.rate * 100)
    if (raw > ceiling) { notes.push(`${fmtMonth(m.month)} is capped at ${ceiling}% (it was ${raw}%): money coming in (refunds, transfers from other people) was more than you spent.`); return { month: m.month, rate: ceiling, raw, status: 'capped_high' } }
    if (raw < floor) { notes.push(`${fmtMonth(m.month)} is capped at ${floor}% (it was ${raw}%): you spent far more than you earned.`); return { month: m.month, rate: floor, raw, status: 'capped_low' } }
    return { month: m.month, rate: raw, raw, status: 'ok' }
  })
  return { points, notes }
}

export function byCategory(txns: Txn[], sign: 'expense' | 'income' = 'expense') {
  const m = new Map<string, number>()
  for (const t of txns) {
    const v = sign === 'income' ? (isIncome(t) ? t.amount : 0) : spendOf(t)
    if (v) m.set(t.category, (m.get(t.category) ?? 0) + v)
  }
  return [...m.entries()].filter(([, v]) => v > 0).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value)
}

export function categoryTrend(txns: Txn[], top: string[]) {
  const months = new Map<string, Record<string, number | string>>()
  for (const t of txns) {
    const v = spendOf(t)
    if (!v) continue
    const k = monthOf(t.date)
    const row = months.get(k) ?? { month: k }
    const c = top.includes(t.category) ? t.category : 'Everything else'
    row[c] = ((row[c] as number) ?? 0) + v
    months.set(k, row)
  }
  for (const row of months.values()) for (const k of Object.keys(row)) if (k !== 'month') row[k] = Math.max(0, row[k] as number)
  return [...months.values()].sort((a, b) => String(a.month).localeCompare(String(b.month)))
}

export function topMerchants(txns: Txn[], n = 8) {
  const m = new Map<string, { name: string; total: number; count: number }>()
  for (const t of txns) {
    const v = spendOf(t)
    if (!v) continue
    const name = merchantOf(t.description)
    const r = m.get(name) ?? { name, total: 0, count: 0 }
    r.total += v; if (v > 0) r.count++
    m.set(name, r)
  }
  return [...m.values()].filter(r => r.total > 0).sort((a, b) => b.total - a.total).slice(0, n)
}

export function recurring(txns: Txn[]) {
  const m = new Map<string, Txn[]>()
  for (const t of txns) {
    if (t.amount >= 0 || isTransfer(t)) continue
    const k = merchantOf(t.description)
    ;(m.get(k) ?? m.set(k, []).get(k)!).push(t)
  }
  const out: { name: string; avg: number; months: number; category: string }[] = []
  for (const [name, list] of m) {
    const months = new Set(list.map(t => monthOf(t.date)))
    if (months.size < 2) continue
    const amts = list.map(t => -t.amount).sort((a, b) => a - b)
    const med = amts[Math.floor(amts.length / 2)]
    const close = amts.filter(a => Math.abs(a - med) <= med * 0.15).length
    if (close / amts.length < 0.7) continue
    // a real subscription/bill hits about once per month, not several times
    if (list.length > months.size * 1.5) continue
    out.push({ name, avg: med, months: months.size, category: list[0].category })
  }
  return out.sort((a, b) => b.avg - a.avg)
}

export function weekdaySpend(txns: Txn[]) {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const v = Array(7).fill(0)
  for (const t of txns) { const s = spendOf(t); if (s > 0) v[new Date(t.date + 'T00:00:00').getDay()] += s }
  return days.map((d, i) => ({ day: d, value: v[i] }))
}

export function dailySpend(txns: Txn[]) {
  const m = new Map<string, number>()
  for (const t of txns) { const s = spendOf(t); if (s > 0) m.set(t.date, (m.get(t.date) ?? 0) + s) }
  return m
}

/** Whole-calendar span covered by the data, in months (used for honest "per month" averages). */
export function spanMonths(txns: Txn[]) {
  if (!txns.length) return 1
  const d = txns.map(t => t.date).sort()
  const days = (new Date(d[d.length - 1]).getTime() - new Date(d[0]).getTime()) / 864e5 + 1
  return Math.max(1, days / 30.44)
}
export function spanDays(txns: Txn[]) {
  if (!txns.length) return 1
  const d = txns.map(t => t.date).sort()
  return Math.max(1, Math.round((new Date(d[d.length - 1]).getTime() - new Date(d[0]).getTime()) / 864e5) + 1)
}

export const fmtMonth = (k: string, long = false) =>
  new Date(k + '-01T00:00:00').toLocaleDateString('en-US', { month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit' })

/** Continuous daily spend with a trailing 7-day average. */
export function dailySeries(txns: Txn[]) {
  const days = dailySpend(txns)
  if (!days.size) return []
  const keys = [...days.keys()].sort()
  const out: { date: string; value: number; avg7: number }[] = []
  const win: number[] = []
  const end = new Date(keys[keys.length - 1] + 'T00:00:00')
  for (const d = new Date(keys[0] + 'T00:00:00'); d <= end; d.setDate(d.getDate() + 1)) {
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const v = days.get(k) ?? 0
    win.push(v); if (win.length > 7) win.shift()
    out.push({ date: k, value: v, avg7: win.reduce((a, b) => a + b, 0) / win.length })
  }
  return out
}

const daysIn = (m: string) => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate()

export interface PaceResult {
  rows: { day: number; cur?: number; prev?: number }[]
  month: string; prevMonth: string | null
  day: number                      // last day counted for `month` (today for the current month, otherwise the month's last day)
  daysInMonth: number
  isCurrent: boolean
  spent: number                    // net spending so far
  prevSameDay: number | null       // what the previous month had spent by the same day
  prevTotal: number | null
  finishAtPrevPace: number | null  // so far, plus whatever the rest of last month looked like (more robust than a straight line: rent and big bills are lumpy)
}

/**
 * Cumulative NET spending (refunds and credits reduce it, exactly like every other number on the dashboard)
 * through the month, against the month before. The current month runs to today, not to its last purchase.
 */
export function paceSeries(txns: Txn[], month: string, prevMonth: string | null, today: string): PaceResult {
  const net = (m: string) => {
    const per = Array(32).fill(0)
    for (const t of txns) if (monthOf(t.date) === m) per[+t.date.slice(8, 10)] += spendOf(t)
    return per
  }
  const dim = daysIn(month), isCurrent = month === today.slice(0, 7)
  const day = month > today.slice(0, 7) ? 0 : isCurrent ? Math.min(+today.slice(8, 10), dim) : dim
  const cum = (per: number[], upTo: number) => { let run = 0; return per.map((v, i) => (i === 0 || i > upTo ? run : (run += v))) }
  const cur = cum(net(month), day)
  const pdim = prevMonth ? daysIn(prevMonth) : 0
  const prev = prevMonth ? cum(net(prevMonth), pdim) : null
  const len = Math.max(dim, pdim)
  const rows = Array.from({ length: len }, (_, i) => ({
    day: i + 1,
    ...(i + 1 <= day ? { cur: cur[i + 1] } : {}),
    ...(prev && i + 1 <= pdim ? { prev: prev[i + 1] } : {}),
  }))
  const spent = day ? cur[day] : 0
  const prevSameDay = prev ? prev[Math.min(day, pdim)] : null
  const prevTotal = prev ? prev[pdim] : null
  return { rows, month, prevMonth, day, daysInMonth: dim, isCurrent, spent, prevSameDay, prevTotal, finishAtPrevPace: isCurrent && prevSameDay != null && prevTotal != null ? spent + (prevTotal - prevSameDay) : null }
}

export interface DailyStats { total: number; days: number; avg: number; median: number; peak: { date: string; value: number } | null; noSpendDays: number; bigDays: number }
/** Summary for the daily spending chart: a "big day" is one that is well above what a typical spending day looks like. */
export function dailyStats(series: { date: string; value: number }[]): DailyStats {
  const total = series.reduce((a, d) => a + d.value, 0)
  const spendDays = series.filter(d => d.value > 0).map(d => d.value).sort((a, b) => a - b)
  const median = spendDays.length ? spendDays[Math.floor((spendDays.length - 1) / 2)] : 0
  const peak = series.reduce<{ date: string; value: number } | null>((p, d) => (!p || d.value > p.value ? { date: d.date, value: d.value } : p), null)
  return { total, days: series.length, avg: series.length ? total / series.length : 0, median, peak: peak && peak.value > 0 ? peak : null, noSpendDays: series.filter(d => d.value <= 0).length, bigDays: series.filter(d => median > 0 && d.value > median * 4).length }
}

export function largestExpenses(txns: Txn[], n = 6, skip: Set<string> = new Set()) {
  return txns.filter(t => spendOf(t) > 0 && !skip.has(merchantOf(t.description))).sort((a, b) => spendOf(b) - spendOf(a)).slice(0, n)
}
