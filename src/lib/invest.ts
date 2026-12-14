/* Portfolio maths. Pure functions: no network, no React. */

export interface InvAccount { id: string; name: string; mask: string | null; type: string; subtype: string | null; balance: number | null; currency: string | null }
export interface InvHolding { accountId: string; securityId: string; quantity: number; price: number; value: number; costBasis: number | null; currency: string; priceAsOf: string | null }
export interface InvSecurity { id: string; name: string; ticker: string | null; type: string; isCash: boolean; currency: string | null; mic: string | null; sector: string | null; industry: string | null }
/** Plaid sign: amount > 0 = cash leaves the account (buys, withdrawals); amount < 0 = cash arrives (sells, dividends, deposits). */
export interface InvTxn { id: string; accountId: string; securityId: string | null; date: string; name: string; type: string; subtype: string; quantity: number; price: number; amount: number; fees: number; currency: string | null }
export interface InvSnapshot { date: string; total: Record<string, number>; accounts: Record<string, number> }
export interface InvestItem {
  id: string; name: string; provider: 'plaid' | 'demo'; status: 'ok' | 'consent_required' | 'error'; error: string | null; asOf: number | null
  accounts: InvAccount[]; holdings: InvHolding[]; securities: Record<string, InvSecurity>; txns: InvTxn[]; snapshots: InvSnapshot[]
}
export interface InvestPayload { historyAvailable: boolean; items: InvestItem[] }

export type Rates = Record<string, number>
/** Amount in the base currency, or null when it is foreign and no rate is known. */
export const toBase = (amount: number, ccy: string | null | undefined, base: string, rates: Rates): number | null =>
  !ccy || ccy === base ? amount : rates[ccy] > 0 ? amount * rates[ccy] : null

/* ---------- positions ---------- */
export interface Position {
  key: string; itemId: string; name: string; ticker: string | null; type: string; accountId: string; account: string; accountType: string
  currency: string; qty: number; price: number; value: number; cost: number | null; isCash: boolean; sector: string | null; mic: string | null; securityId: string
  priceAsOf: string | null  // date of the broker's price
  live?: { price: number; value: number; changePct: number | null; source: 'finnhub' | 'alphavantage'; asOf: string; isLive: boolean }   // set when a newer market quote replaced the broker's price
  brokerValue?: number     // the broker-reported value before a live quote replaced it
  leveraged: boolean       // 2x / 3x funds: they amplify a single day's move, so they are not "diversified" funds
  residual: boolean        // synthetic cash line: account balance minus the holdings the broker itemised
}
/** 2x / 3x / leveraged funds (name-based: brokers don't flag them). */
export const isLeveraged = (name: string) => /\b[23]\s?x\b|\bleverag/i.test(name)
export const accountLabel = (a: InvAccount | undefined) => (a ? `${a.name}${a.mask ? ` ••${a.mask}` : ''}` : 'Account')

/**
 * Holdings per account, plus a "cash" line for whatever the account balance includes that the broker did not itemise.
 * (Wealthsimple reports positions but not uninvested cash, so summing holdings alone understates the account.)
 */
export function positions(items: InvestItem[], rates: Record<string, number> = {}): Position[] {
  const out: Position[] = []
  for (const it of items) {
    const acc = new Map(it.accounts.map(a => [a.id, a]))
    for (const h of it.holdings) {
      const s = it.securities[h.securityId]
      out.push({
        key: `${it.id}:${h.accountId}:${h.securityId}`, itemId: it.id, securityId: h.securityId, name: s?.name ?? 'Unknown', ticker: s?.ticker ?? null,
        type: s?.isCash ? 'cash' : s?.type ?? 'other', accountId: h.accountId, account: accountLabel(acc.get(h.accountId)), accountType: acc.get(h.accountId)?.subtype ?? acc.get(h.accountId)?.type ?? '',
        currency: h.currency, qty: h.quantity, price: h.price, value: h.value, cost: h.costBasis, isCash: !!s?.isCash || s?.type === 'cash', sector: s?.sector ?? null, mic: s?.mic ?? null,
        leveraged: isLeveraged(s?.name ?? ''), residual: false, priceAsOf: h.priceAsOf,
      })
    }
    if (it.holdings.length) {
      for (const a of it.accounts) {
        if (a.balance == null || !a.currency) continue
        // holdings may be in another currency than the account: convert before comparing with the balance (no rate, no cash line)
        let heldInAcct = 0, ok = true
        for (const h of it.holdings) {
          if (h.accountId !== a.id) continue
          const r = h.currency === a.currency ? 1 : rates[`${h.currency}>${a.currency}`]
          if (!(r > 0)) { ok = false; break }
          heldInAcct += h.value * r
        }
        if (!ok) continue
        const gap = a.balance - heldInAcct
        if (gap > Math.max(1, a.balance * 0.005)) {
          out.push({
            key: `${it.id}:${a.id}:residual`, itemId: it.id, securityId: 'residual', name: 'Cash & other (not itemised by your broker)', ticker: null, type: 'cash', accountId: a.id,
            account: accountLabel(a), accountType: a.subtype ?? a.type, currency: a.currency ?? '', qty: 0, price: 1, value: gap, cost: null, isCash: true, sector: null, mic: null, leveraged: false, residual: true, priceAsOf: null,
          })
        }
      }
    }
  }
  return out
}

export const TYPE_LABEL: Record<string, string> = { etf: 'ETFs', equity: 'Stocks', 'mutual fund': 'Mutual funds', cryptocurrency: 'Crypto', cash: 'Cash', 'fixed income': 'Bonds', derivative: 'Options & derivatives', other: 'Other' }
export const typeLabel = (t: string) => TYPE_LABEL[t] ?? 'Other'

export interface PortfolioSummary { value: number; cost: number; pl: number; plPct: number | null; cash: number; positions: number; missing: string[]; hasCost: boolean }
export function summarize(pos: Position[], base: string, rates: Rates): PortfolioSummary {
  let value = 0, cash = 0, cost = 0, costedValue = 0
  const missing = new Set<string>()
  for (const p of pos) {
    const v = toBase(p.value, p.currency, base, rates)
    if (v === null) { missing.add(p.currency); continue }
    value += v
    if (p.isCash) cash += v
    if (!p.isCash && p.cost != null) { cost += toBase(p.cost, p.currency, base, rates) ?? 0; costedValue += v }
  }
  const pl = costedValue - cost
  return { value, cost, pl, plPct: cost > 0 ? pl / cost : null, cash, positions: pos.filter(p => !p.isCash).length, missing: [...missing], hasCost: cost > 0 }
}

/** P/L for one position (null when the broker did not report a cost basis). */
export const plOf = (p: Position) => (p.cost != null && !p.isCash ? { pl: p.value - p.cost, pct: p.cost > 0 ? (p.value - p.cost) / p.cost : null } : null)

export type AllocBy = 'holding' | 'account' | 'type' | 'currency' | 'sector'
export function allocation(pos: Position[], base: string, rates: Rates, by: AllocBy): { name: string; value: number; pct: number }[] {
  const m = new Map<string, number>()
  for (const p of pos) {
    const v = toBase(p.value, p.currency, base, rates)
    if (v === null || v <= 0) continue
    const k = by === 'holding' ? (p.isCash ? 'Cash' : p.ticker ?? p.name) : by === 'account' ? p.account : by === 'type' ? (p.leveraged ? 'Leveraged funds' : typeLabel(p.type)) : by === 'currency' ? p.currency || '?' : p.isCash ? 'Cash' : p.sector ?? (p.type === 'etf' ? 'Funds / ETFs' : 'Unclassified')
    m.set(k, (m.get(k) ?? 0) + v)
  }
  const total = [...m.values()].reduce((a, b) => a + b, 0)
  return [...m].map(([name, value]) => ({ name, value, pct: total ? value / total : 0 })).sort((a, b) => b.value - a.value)
}

/** "SOXL 12/18/26 100.00 Call" -> "2026-12-18" */
export function optionExpiry(name: string): string | null {
  const m = name.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/)
  if (!m) return null
  const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]
  return `${y}-${String(+m[1]).padStart(2, '0')}-${String(+m[2]).padStart(2, '0')}`
}

/* ---------- concentration & risk ---------- */
export interface Concentration { n: number; top1: { name: string; pct: number; type: string } | null; top3: number; hhi: number; effectiveN: number; singleStocks: number; crypto: number; funds: number; leveraged: number }
/** Weights among invested (non-cash) holdings; the same security held in two accounts counts once. */
export function concentration(pos: Position[], base: string, rates: Rates): Concentration {
  const m = new Map<string, { name: string; v: number; type: string }>()
  for (const p of pos) {
    if (p.isCash) continue
    const v = toBase(p.value, p.currency, base, rates)
    if (v === null || v <= 0) continue
    const k = p.ticker ?? p.name, e = m.get(k) ?? { name: k, v: 0, type: p.leveraged ? 'leveraged' : p.type }
    e.v += v; m.set(k, e)
  }
  const total = [...m.values()].reduce((a, e) => a + e.v, 0)
  const ws = [...m.values()].map(e => ({ ...e, w: total ? e.v / total : 0 })).sort((a, b) => b.w - a.w)
  const hhi = ws.reduce((a, e) => a + e.w * e.w, 0)
  return {
    n: ws.length, top1: ws[0] ? { name: ws[0].name, pct: ws[0].w, type: ws[0].type } : null, top3: ws.slice(0, 3).reduce((a, e) => a + e.w, 0),
    hhi, effectiveN: hhi ? 1 / hhi : 0,
    singleStocks: ws.filter(e => e.type === 'equity' || e.type === 'leveraged').reduce((a, e) => a + e.w, 0), crypto: ws.filter(e => e.type === 'cryptocurrency').reduce((a, e) => a + e.w, 0),
    funds: ws.filter(e => e.type === 'etf' || e.type === 'mutual fund').reduce((a, e) => a + e.w, 0),
    leveraged: ws.filter(e => e.type === 'leveraged').reduce((a, e) => a + e.w, 0),
  }
}

export interface RiskFactor { label: string; level: 'low' | 'medium' | 'high'; points: number; detail: string }
export interface RiskAssessment { score: number; level: 'Low' | 'Moderate' | 'High' | 'Unknown'; factors: RiskFactor[] }
export interface PriceRisk { vol: number | null; maxDrawdown: number | null; beta: number | null; coverage: number }
const pct = (x: number) => `${Math.round(x * 100)}%`

/** An explainable score: every point comes from a listed factor, so the user can see why. */
export function assess(pos: Position[], base: string, rates: Rates, price?: PriceRisk | null): RiskAssessment {
  const c = concentration(pos, base, rates)
  if (!c.n) return { score: 0, level: 'Unknown', factors: [] }
  const f: RiskFactor[] = []
  const add = (label: string, points: number, detail: string) => f.push({ label, points, level: points >= 2 ? 'high' : points === 1 ? 'medium' : 'low', detail })

  // A fund already holds many companies, so a big position in one fund is less risky than in one stock.
  // (We cannot see inside the fund; a narrow sector fund would be riskier than this assumes.)
  const t1 = c.top1!.pct, topIsFund = c.top1!.type === 'etf' || c.top1!.type === 'mutual fund'
  const fundNote = ' It is a fund, which already spreads across many companies.'
  add('Largest holding', Math.max(0, (t1 > 0.4 ? 3 : t1 > 0.25 ? 2 : t1 > 0.15 ? 1 : 0) - (topIsFund ? 2 : 0)), `${c.top1!.name} is ${pct(t1)} of your invested money.${topIsFund ? fundNote : ''}`)
  add('Top 3 holdings', Math.max(0, (c.top3 > 0.8 ? 2 : c.top3 > 0.65 ? 1 : 0) - (c.funds >= 0.5 ? 1 : 0)), `Your three biggest holdings make up ${pct(c.top3)}.`)
  add('Diversification', c.funds >= 0.5 ? 0 : c.effectiveN < 3 ? 2 : c.effectiveN < 6 ? 1 : 0, c.funds >= 0.5 ? `${pct(c.funds)} is in funds, which are diversified by design (you hold ${c.n} positions).` : `Behaves like about ${c.effectiveN.toFixed(1)} equally sized holdings (you hold ${c.n}).`)
  if (c.leveraged > 0) add('Leveraged funds', c.leveraged > 0.5 ? 3 : c.leveraged > 0.2 ? 2 : 1, `${pct(c.leveraged)} is in 2x/3x leveraged funds. They magnify each day's move of (usually) a single company or sector, and daily resetting means they can lose value even if the underlying ends flat. They are built for short-term trading, not holding.`)
  const opts = pos.filter(p => !p.isCash && p.type === 'derivative')
  if (opts.length) {
    const tot = pos.filter(p => !p.isCash).reduce((a, p) => a + (toBase(p.value, p.currency, base, rates) ?? 0), 0)
    const ov = opts.reduce((a, p) => a + (toBase(p.value, p.currency, base, rates) ?? 0), 0)
    const exp = opts.map(p => optionExpiry(p.name)).filter((d): d is string => !!d).sort()[0]
    add('Options', tot && ov / tot > 0.05 ? 2 : 1, `${opts.length} option contract${opts.length === 1 ? '' : 's'} (${pct(tot ? ov / tot : 0)} of invested)${exp ? `, the nearest expires ${exp}` : ''}. An option can lose its entire value at expiry.`)
  }
  add('Individual stocks', c.singleStocks > 0.5 ? 2 : c.singleStocks > 0.25 ? 1 : 0, `${pct(c.singleStocks)} is in individual company stocks rather than funds.`)
  if (c.crypto > 0) add('Crypto', c.crypto > 0.1 ? 2 : 1, `${pct(c.crypto)} is in cryptocurrency.`)
  const cur = allocation(pos, base, rates, 'currency').find(a => a.name !== base)
  if (cur) add('Currency exposure', cur.pct > 0.5 ? 1 : 0, `${pct(cur.pct)} is held in ${cur.name}, so exchange rates move its value in ${base}.`)
  const type = allocation(pos, base, rates, 'type')
  const eq = ['ETFs', 'Stocks', 'Mutual funds', 'Leveraged funds'].reduce((a, n) => a + (type.find(x => x.name === n)?.pct ?? 0), 0)
  const bonds = type.find(a => a.name === 'Bonds')?.pct ?? 0
  add('Stock market exposure', eq > 0.95 && bonds < 0.05 ? 1 : 0, `${pct(eq)} is in stocks and stock funds${bonds ? `, ${pct(bonds)} in bonds` : ', none in bonds'}. A broad market fall hits almost all of it.`)
  if (price) {
    if (price.vol != null) add('Volatility', price.vol > 0.25 ? 2 : price.vol > 0.18 ? 1 : 0, `Recent annualised volatility is about ${pct(price.vol)} (covers ${pct(price.coverage)} of your holdings).`)
    if (price.maxDrawdown != null) add('Worst drop', price.maxDrawdown < -0.25 ? 2 : price.maxDrawdown < -0.15 ? 1 : 0, `The biggest peak to trough fall in the recent period was ${pct(-price.maxDrawdown)}.`)
    if (price.beta != null) add('Market sensitivity (beta)', price.beta > 1.3 ? 1 : 0, `Beta ${price.beta.toFixed(2)}: it tends to move ${price.beta > 1 ? 'more' : 'less'} than the market.`)
  }
  const score = f.reduce((a, x) => a + x.points, 0)
  return { score, level: score >= 6 ? 'High' : score >= 3 ? 'Moderate' : 'Low', factors: f }
}

/* ---------- transactions: contributions, returns, patterns ---------- */
export type Kind = 'contribution' | 'withdrawal' | 'buy' | 'sell' | 'dividend' | 'interest' | 'fee' | 'other'
export function classify(t: Pick<InvTxn, 'type' | 'subtype' | 'amount'>): Kind {
  const type = (t.type || '').toLowerCase(), st = `${type} ${(t.subtype || '').toLowerCase()}`
  if (type === 'buy') return 'buy'
  if (type === 'sell') return 'sell'
  if (type === 'fee' || /\bfee\b/.test(st)) return 'fee'
  if (/dividend/.test(st)) return 'dividend'
  if (/interest/.test(st)) return 'interest'
  if (type === 'cash' || type === 'transfer') {
    if (/withdraw/.test(st)) return 'withdrawal'
    if (/deposit|contribution/.test(st)) return 'contribution'
    return t.amount < 0 ? 'contribution' : 'withdrawal'
  }
  return 'other'
}

const monthOf = (d: string) => d.slice(0, 7)
export interface MonthFlow { month: string; contributions: number; withdrawals: number; buys: number; income: number }
export function monthlyFlows(txns: InvTxn[], base: string, rates: Rates): MonthFlow[] {
  const m = new Map<string, MonthFlow>()
  for (const t of txns) {
    const a = toBase(Math.abs(t.amount), t.currency, base, rates)
    if (a === null) continue
    const k = monthOf(t.date), r = m.get(k) ?? { month: k, contributions: 0, withdrawals: 0, buys: 0, income: 0 }
    const kind = classify(t)
    if (kind === 'contribution') r.contributions += a
    else if (kind === 'withdrawal') r.withdrawals += a
    else if (kind === 'buy') r.buys += a
    else if (kind === 'dividend' || kind === 'interest') r.income += a
    m.set(k, r)
  }
  return [...m.values()].sort((a, b) => a.month.localeCompare(b.month))
}

/** Annualised money-weighted return (XIRR). flows: investor perspective (money in = negative, value/withdrawals = positive). */
export function xirr(flows: { date: string; amount: number }[]): number | null {
  const f = flows.filter(x => x.amount !== 0)
  if (f.length < 2 || !f.some(x => x.amount < 0) || !f.some(x => x.amount > 0)) return null
  const t0 = new Date(f[0].date).getTime()
  const yrs = (d: string) => (new Date(d).getTime() - t0) / (365 * 864e5)
  const npv = (r: number) => f.reduce((a, x) => a + x.amount / Math.pow(1 + r, yrs(x.date)), 0)
  let lo = -0.99, hi = 10
  if (npv(lo) * npv(hi) > 0) return null
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (npv(lo) * npv(mid) <= 0) hi = mid; else lo = mid }
  return (lo + hi) / 2
}

export interface Returns { netContributed: number; gain: number; gainPct: number | null; xirr: number | null; since: string | null; days: number; reliable: boolean }
export function returns(txns: InvTxn[], valueNow: number, today: string, base: string, rates: Rates): Returns {
  const flows: { date: string; amount: number }[] = []
  let net = 0
  for (const t of [...txns].sort((a, b) => a.date.localeCompare(b.date))) {
    const k = classify(t)
    if (k !== 'contribution' && k !== 'withdrawal') continue
    const a = toBase(Math.abs(t.amount), t.currency, base, rates)
    if (a === null) continue
    const signed = k === 'contribution' ? a : -a
    net += signed
    flows.push({ date: t.date, amount: -signed })
  }
  const since = flows[0]?.date ?? null
  const days = since ? Math.round((new Date(today).getTime() - new Date(since).getTime()) / 864e5) : 0
  const x = days >= 90 && valueNow > 0 ? xirr([...flows, { date: today, amount: valueNow }]) : null
  const gainPct = net > 0 ? (valueNow - net) / net : null
  // Brokers only give a limited history. If the account is worth far more than the deposits we can see,
  // the older deposits are missing and any "return" would be fiction, so say so instead of showing it.
  const reliable = net > 0 && (gainPct ?? 0) < 2 && (x == null || x < 1.5)
  return { netContributed: net, gain: valueNow - net, gainPct, xirr: x, since, days, reliable }
}

export interface DcaStats { months: number; monthsWithContribution: number; consistency: number; streak: number; avgContribution: number | null; avgBuyGapDays: number | null; lastBuy: string | null; buys: number }
export function dcaStats(txns: InvTxn[], base: string, rates: Rates, today: string): DcaStats {
  const flows = monthlyFlows(txns, base, rates)
  const contrib = flows.filter(f => f.contributions > 0)
  const start = flows[0]?.month ?? monthOf(today), end = monthOf(today)
  const span = (+end.slice(0, 4) - +start.slice(0, 4)) * 12 + (+end.slice(5) - +start.slice(5)) + 1
  const has = new Set(contrib.map(f => f.month))
  let streak = 0
  for (let y = +end.slice(0, 4), m = +end.slice(5); ; m--) {
    if (m === 0) { m = 12; y-- }
    const k = `${y}-${String(m).padStart(2, '0')}`
    if (k < start) break
    if (has.has(k)) streak++
    else if (k === end) continue                       // the current month may not have its contribution yet
    else break
  }
  const buys = txns.filter(t => classify(t) === 'buy').map(t => t.date).sort()
  const gaps = buys.slice(1).map((d, i) => (new Date(d).getTime() - new Date(buys[i]).getTime()) / 864e5).filter(g => g > 0)
  return {
    months: span, monthsWithContribution: has.size, consistency: span ? has.size / span : 0, streak,
    avgContribution: contrib.length ? contrib.reduce((a, f) => a + f.contributions, 0) / contrib.length : null,
    avgBuyGapDays: gaps.length ? gaps.reduce((a, g) => a + g, 0) / gaps.length : null, lastBuy: buys[buys.length - 1] ?? null, buys: buys.length,
  }
}

/* ---------- value history ---------- */
export function valueSeries(snaps: InvSnapshot[], base: string, rates: Rates): { date: string; value: number }[] {
  const out: { date: string; value: number }[] = []
  for (const s of snaps) {
    let v = 0, ok = true
    for (const [c, amt] of Object.entries(s.total)) { const b = toBase(amt, c, base, rates); if (b === null) { ok = false; break } v += b }
    if (ok) out.push({ date: s.date, value: v })
  }
  return out
}
export function cumulativeContributions(txns: InvTxn[], base: string, rates: Rates): { date: string; net: number }[] {
  let net = 0
  const out: { date: string; net: number }[] = []
  for (const t of [...txns].sort((a, b) => a.date.localeCompare(b.date))) {
    const k = classify(t)
    if (k !== 'contribution' && k !== 'withdrawal') continue
    const a = toBase(Math.abs(t.amount), t.currency, base, rates)
    if (a === null) continue
    net += k === 'contribution' ? a : -a
    out.push({ date: t.date, net })
  }
  return out
}

/** Combine the value history of several connections: on a day one has no snapshot, its last known value is carried forward. */
export function mergeSnapshots(lists: InvSnapshot[][]): InvSnapshot[] {
  const dates = [...new Set(lists.flatMap(l => l.map(s => s.date)))].sort()
  return dates.map(date => {
    const total: Record<string, number> = {}, accounts: Record<string, number> = {}
    for (const l of lists) {
      const last = [...l].reverse().find(s => s.date <= date)
      if (!last) continue
      for (const [c, v] of Object.entries(last.total)) total[c] = (total[c] ?? 0) + v
      Object.assign(accounts, last.accounts)
    }
    return { date, total, accounts }
  })
}

/* ---------- returns when the broker's deposit history is incomplete ---------- */

export interface Tracked { since: string; days: number; startValue: number; endValue: number; netFlows: number; ret: number | null }
/**
 * Return since SpendLens started tracking the account (needs no deposit history): the value then, the value now, and any deposits
 * or withdrawals in between. Modified Dietz: gain divided by the start value plus time-weighted deposits.
 */
export function trackedReturn(series: { date: string; value: number }[], txns: InvTxn[], base: string, rates: Rates): Tracked | null {
  if (series.length < 2) return null
  const s = series[0], e = series[series.length - 1]
  const day = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 864e5
  const T = day(s.date, e.date)
  if (T < 1) return null
  let F = 0, W = 0
  for (const t of txns) {
    const k = classify(t)
    if ((k !== 'contribution' && k !== 'withdrawal') || t.date <= s.date || t.date > e.date) continue
    const a = toBase(Math.abs(t.amount), t.currency, base, rates)
    if (a === null) continue
    const f = k === 'contribution' ? a : -a
    F += f; W += f * (T - day(s.date, t.date)) / T
  }
  const denom = s.value + W
  return { since: s.date, days: Math.round(T), startValue: s.value, endValue: e.value, netFlows: F, ret: denom > 0 ? (e.value - s.value - F) / denom : null }
}

export interface ManualReturn { accounts: number; entered: number; netDeposits: number; value: number; gain: number; gainPct: number | null }
/** Gain on the net deposits the user typed in (the broker's own "net deposits" figure), for the accounts they filled in. */
export function manualReturn(rows: { id: string; value: number | null }[], deposits: Record<string, number>): ManualReturn | null {
  const used = rows.filter(r => r.value != null && Number.isFinite(deposits[r.id]) && deposits[r.id] >= 0)
  if (!used.length) return null
  const netDeposits = used.reduce((a, r) => a + deposits[r.id], 0), value = used.reduce((a, r) => a + r.value!, 0)
  return { accounts: rows.length, entered: used.length, netDeposits, value, gain: value - netDeposits, gainPct: netDeposits > 0 ? (value - netDeposits) / netDeposits : null }
}


/* ---------- live prices ---------- */

export interface LiveQuote { price: number; currency: string; asOf: string; prevClose: number | null; changePct: number | null; source: 'finnhub' | 'alphavantage'; live: boolean }
export type LiveQuoteResult = { ok: true; quote: LiveQuote } | { ok: false; reason: string }
export interface QuotesPayload { providers: { finnhub: boolean; alphavantage: boolean }; quotes: Record<string, LiveQuoteResult> }

export interface PricingStats { eligible: number; priced: number; live: number; rejected: { ticker: string; reason: string }[]; latest: string | null }

/**
 * Replace the broker's price with a market quote where that is safe. A quote is used only if:
 *  - it is converted into the currency the broker values the holding in (the broker shows US funds in CAD in a CAD account),
 *  - it is within 2x of the broker's price (a quote for the wrong instrument, or a unit mix-up, must not silently rewrite the portfolio),
 *  - it is real-time, or an end-of-day close that is NEWER than the broker's own price (never replace fresh data with stale data).
 * fx is keyed "USD>CAD".
 */
export function applyQuotes(pos: Position[], quotes: Record<string, LiveQuoteResult> | null, fx: Record<string, number>): { positions: Position[]; stats: PricingStats } {
  const rejected: { ticker: string; reason: string }[] = []
  let eligible = 0, priced = 0, live = 0, latest: string | null = null
  const out = pos.map(p => {
    if (p.isCash || p.residual || p.type === 'derivative' || !p.ticker) return p
    eligible++
    const r = quotes?.[p.ticker]
    if (!r) return p
    if (!r.ok) { rejected.push({ ticker: p.ticker, reason: r.reason }); return p }
    const q = r.quote
    const rate = q.currency === p.currency ? 1 : fx[`${q.currency}>${p.currency}`]
    if (!(rate > 0)) { rejected.push({ ticker: p.ticker, reason: 'no_fx' }); return p }
    const price = q.price * rate
    const ratio = p.price > 0 ? price / p.price : 1
    if (ratio < 0.5 || ratio > 2) { rejected.push({ ticker: p.ticker, reason: 'mismatch' }); return p }
    if (!q.live && !(p.priceAsOf && q.asOf.slice(0, 10) > p.priceAsOf)) { rejected.push({ ticker: p.ticker, reason: 'older_than_broker' }); return p }
    priced++; if (q.live) live++
    if (!latest || q.asOf > latest) latest = q.asOf
    return { ...p, price, value: p.qty * price, brokerValue: p.value, live: { price, value: p.qty * price, changePct: q.changePct, source: q.source, asOf: q.asOf, isLive: q.live } }
  })
  return {
    positions: out,
    stats: { eligible, priced, live, rejected, latest },
  }
}


/**
 * Some brokers (Wealthsimple, via Plaid) label US-listed holdings with the ACCOUNT currency (CAD) while the prices and values are in the
 * security's own currency (USD). The tell: the account balance equals the CAD holdings plus the USD holdings times the market rate.
 * When that fits within 3%, relabel those holdings with their real currency. `implied` is the rate the broker itself used,
 * so converting with it reproduces the broker's balance exactly.
 */
export function fixMislabelledCurrency(items: InvestItem[], rates: Record<string, number>): { items: InvestItem[]; implied: Record<string, number>; fixed: { account: string; from: string; to: string; implied: number }[] } {
  const fixed: { account: string; from: string; to: string; implied: number }[] = []
  const sums: Record<string, { w: number; r: number }> = {}
  const out = items.map(it => {
    const holdings = it.holdings.map(h => ({ ...h }))
    const secCcy = (h: InvHolding) => it.securities[h.securityId]?.currency ?? null
    const isCash = (h: InvHolding) => !!it.securities[h.securityId]?.isCash
    for (const a of it.accounts) {
      const ac = a.currency
      if (!ac || a.balance == null) continue
      const hs = holdings.filter(h => h.accountId === a.id)
      const foreign = new Set(hs.filter(h => h.currency === ac && !isCash(h) && secCcy(h) && secCcy(h) !== ac).map(h => secCcy(h)!))
      for (const F of foreign) {
        const market = rates[`${F}>${ac}`]
        if (!(market > 0)) continue
        const mis = (h: InvHolding) => h.currency === ac && !isCash(h) && secCcy(h) === F
        const sF = hs.filter(mis).reduce((x, h) => x + h.value, 0)
        const rest = hs.filter(h => !mis(h)).reduce((x, h) => x + h.value, 0)
        if (sF <= 0) continue
        const implied = (a.balance - rest) / sF
        if (Math.abs(implied / market - 1) > 0.03) continue
        for (const h of hs) if (mis(h)) h.currency = F
        fixed.push({ account: a.name, from: ac, to: F, implied })
        const k = `${F}>${ac}`; sums[k] = { w: (sums[k]?.w ?? 0) + sF, r: (sums[k]?.r ?? 0) + sF * implied }
      }
    }
    return { ...it, holdings }
  })
  const implied: Record<string, number> = {}
  for (const [k, v] of Object.entries(sums)) implied[k.split('>')[0]] = v.r / v.w     // keyed by the foreign currency, e.g. USD
  return { items: out, implied, fixed }
}
