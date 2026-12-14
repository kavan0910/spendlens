import { isTransfer } from './analytics'
import type { Txn } from './types'

/** The currency you earn and spend in. Every transaction is kept in the currency it happened in; this is what "foreign" is measured against. */
export const HOME_DEFAULT = 'CAD'

/** 1 unit of each currency, in the home currency. Your own rates win over fetched reference rates. */
export function homeRates(home: string, manual: Record<string, number>, fetched: Record<string, number>): Record<string, number> {
  return { ...fetched, ...manual, [home]: 1 }
}

/** A transaction's amount in the display currency, or null when no rate is known for its currency. */
export function convertAmount(t: Pick<Txn, 'amount' | 'currency'>, home: string, display: string, rates: Record<string, number>): number | null {
  const r = (t.currency || home) === home ? 1 : rates[t.currency!]
  const per = display === home ? 1 : rates[display]
  return r > 0 && per > 0 ? t.amount * r / per : null
}

export interface FxResult {
  txns: Txn[]                                              // what analytics should use (converted, or left out when no rate is known)
  missing: { currency: string; count: number; total: number }[]   // foreign-currency transactions that were left out
  foreign: string[]                                        // every foreign currency present (with or without a rate)
}

/**
 * Totals are only meaningful in one currency: the display currency. Every transaction is converted from the currency it
 * happened in (no currency = the home currency). A currency with no known rate is left out of the totals, never silently
 * added as if the amounts were equal. Transfers are ignored by every total anyway, so they never need a rate.
 * `rates` = 1 unit of each currency in the home currency (see homeRates).
 */
export function applyFx(txns: Txn[], home: string, rates: Record<string, number>, display: string = home): FxResult {
  const out: Txn[] = []
  const miss = new Map<string, { count: number; total: number }>()
  const foreign = new Set<string>()
  const per = display === home ? 1 : rates[display] > 0 ? rates[display] : 1
  for (const t of txns) {
    const c = t.currency || home
    if (c !== home && isTransfer(t)) { out.push(t); continue }
    if (c !== home) foreign.add(c)
    const r = c === home ? 1 : rates[c]
    if (!(r > 0)) { const m = miss.get(c) ?? { count: 0, total: 0 }; m.count++; m.total += Math.abs(t.amount); miss.set(c, m); continue }
    out.push(r === per ? t : { ...t, amount: t.amount * r / per })
  }
  return { txns: out, missing: [...miss].map(([currency, v]) => ({ currency, ...v })), foreign: [...foreign] }
}
