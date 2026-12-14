import type { PriceRisk } from './invest'

export interface PricePoint { date: string; close: number }

export interface Split { date: string; factor: number }   // factor = new shares per old share (30 = 30-for-1, 0.1 = 1-for-10)
const SPLIT_SIZES = [2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 40, 50]

/**
 * Free daily prices are NOT adjusted for stock splits, and a split looks exactly like a crash (a 30-for-1 split is a -97% "day").
 * Find overnight moves that match a split ratio and rescale earlier prices so the series is continuous.
 * (A genuine one-day fall of exactly 1/2, 1/3 ... is far rarer than a split; the adjustment is reported in the UI.)
 */
export function adjustSplits(points: PricePoint[]): { points: PricePoint[]; splits: Split[] } {
  const out = points.map(p => ({ ...p }))
  const splits: Split[] = []
  for (let i = out.length - 1; i > 0; i--) {
    const ratio = out[i].close / out[i - 1].close
    let factor = 0
    if (ratio <= 0.36 || (ratio >= 0.485 && ratio <= 0.515)) factor = SPLIT_SIZES.find(n => Math.abs(ratio * n - 1) <= 0.06) ?? 0
    else if (ratio >= 2.8) { const n = SPLIT_SIZES.find(k => Math.abs(ratio / k - 1) <= 0.06); factor = n ? 1 / n : 0 }
    if (!factor) continue
    for (let j = 0; j < i; j++) out[j].close /= factor            // earlier prices expressed in post-split shares
    splits.push({ date: out[i].date, factor })
  }
  return { points: out, splits: splits.reverse() }
}

export function dailyReturns(p: PricePoint[]): { date: string; r: number }[] {
  const out: { date: string; r: number }[] = []
  for (let i = 1; i < p.length; i++) if (p[i - 1].close > 0) out.push({ date: p[i].date, r: p[i].close / p[i - 1].close - 1 })
  return out
}
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / (a.length || 1)
const stdev = (a: number[]) => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)) }
export const annualVol = (p: PricePoint[]) => (p.length < 20 ? null : stdev(dailyReturns(p).map(x => x.r)) * Math.sqrt(252))
export function maxDrawdown(p: PricePoint[]): number | null {
  if (p.length < 20) return null
  let peak = p[0].close, worst = 0
  for (const x of p) { peak = Math.max(peak, x.close); worst = Math.min(worst, x.close / peak - 1) }
  return worst
}
/** Return over the last `days` calendar days. */
export function momentum(p: PricePoint[], days: number): number | null {
  if (p.length < 2) return null
  const last = p[p.length - 1], cutoff = new Date(new Date(last.date).getTime() - days * 864e5).toISOString().slice(0, 10)
  const base = [...p].reverse().find(x => x.date <= cutoff) ?? null
  return base ? last.close / base.close - 1 : null
}
export function beta(asset: PricePoint[], bench: PricePoint[]): number | null {
  const b = new Map(dailyReturns(bench).map(x => [x.date, x.r]))
  const pairs = dailyReturns(asset).filter(x => b.has(x.date)).map(x => [x.r, b.get(x.date)!] as const)
  if (pairs.length < 20) return null
  const ma = mean(pairs.map(x => x[0])), mb = mean(pairs.map(x => x[1]))
  const cov = pairs.reduce((s, x) => s + (x[0] - ma) * (x[1] - mb), 0) / (pairs.length - 1)
  const vb = pairs.reduce((s, x) => s + (x[1] - mb) ** 2, 0) / (pairs.length - 1)
  return vb ? cov / vb : null
}

/** Weighted portfolio return series over the dates every holding has a price for. */
export function portfolioSeries(items: { weight: number; points: PricePoint[] }[]): PricePoint[] {
  const usable = items.filter(i => i.weight > 0 && i.points.length > 20)
  if (!usable.length) return []
  const total = usable.reduce((a, i) => a + i.weight, 0)
  const rets = usable.map(i => new Map(dailyReturns(i.points).map(x => [x.date, x.r])))
  const dates = [...rets[0].keys()].filter(d => rets.every(m => m.has(d))).sort()
  let level = 100
  const out: PricePoint[] = [{ date: dates[0] ?? '', close: level }]
  for (const d of dates) { level *= 1 + usable.reduce((a, i, k) => a + (i.weight / total) * rets[k].get(d)!, 0); out.push({ date: d, close: level }) }
  return out.length > 20 ? out : []
}

/** Risk numbers from whatever price history is available. */
export function priceRisk(items: { weight: number; points: PricePoint[] }[], bench: PricePoint[] | null): PriceRisk | null {
  const covered = items.filter(i => i.points.length > 20)
  if (!covered.length) return null
  const series = portfolioSeries(covered)
  if (!series.length) return null
  const totalW = items.reduce((a, i) => a + i.weight, 0)
  return { vol: annualVol(series), maxDrawdown: maxDrawdown(series), beta: bench ? beta(series, bench) : null, coverage: totalW ? covered.reduce((a, i) => a + i.weight, 0) / totalW : 0 }
}
