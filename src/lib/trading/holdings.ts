import type { Position } from '../invest'
import type { SeedPosition } from './api'

/* Turns brokerage positions (Plaid) into paper-trading positions keyed by Yahoo Finance symbol. */

const SUFFIX: Record<string, string> = { XTSE: '.TO', XTSX: '.V', NEOE: '.NE', XNEO: '.NE', XCNQ: '.CN' }

/** Yahoo symbol for a holding: TSX / TSXV / NEO / CSE listings get their suffix, crypto trades against USD, share classes use a dash. */
export function yahooOf(p: Pick<Position, 'ticker' | 'mic' | 'type'>): string | null {
  if (!p.ticker) return null
  const t = p.ticker.toUpperCase().replace(/\s+/g, '')
  if (!/^[A-Z0-9.\-^=]{1,16}$/.test(t)) return null
  if (p.type === 'cryptocurrency') return t.includes('-') ? t : `${t}-USD`
  if (/\.(TO|V|NE|CN)$/.test(t)) return t
  const suf = p.mic ? SUFFIX[p.mic] : undefined
  return t.replace(/\./g, '-') + (suf ?? '')
}

export interface PaperSeed { positions: SeedPosition[]; cash: { amount: number; currency: string }[]; skipped: string[] }

/** Merges the same security across accounts (quantity-weighted average cost) and separates cash. Options and untickered lines are skipped. */
export function seedFromHoldings(pos: Position[]): PaperSeed {
  const by = new Map<string, SeedPosition & { costTotal: number; costKnown: boolean }>()
  const cash: { amount: number; currency: string }[] = []
  const skipped: string[] = []
  for (const p of pos) {
    if (p.isCash) { if (p.value > 0) cash.push({ amount: p.value, currency: p.currency }); continue }
    const sym = p.type === 'derivative' ? null : yahooOf(p)
    if (!sym || !(p.qty > 0)) { skipped.push(p.ticker ?? p.name); continue }
    const e = by.get(sym)
    const known = p.cost != null && p.cost > 0
    if (e) { e.qty += p.qty; e.costTotal += known ? p.cost! : 0; e.costKnown &&= known }
    else by.set(sym, { symbol: sym, name: p.name, qty: p.qty, avgCost: null, currency: p.currency, costTotal: known ? p.cost! : 0, costKnown: known })
  }
  const positions = [...by.values()].map(({ costTotal, costKnown, ...s }) => ({ ...s, avgCost: costKnown && s.qty > 0 ? costTotal / s.qty : null }))
  return { positions: positions.sort((a, b) => a.symbol.localeCompare(b.symbol)), cash, skipped }
}
