import { amt } from './privacy'
import { useEffect, useState } from 'react'
import type { ImportReport, Txn } from './types'
import { setCustomCategories, type Category } from './categorize'
import { ENV_KEY } from './llm'
import type { SwCsv } from './splitwise'
import type { Bill } from './bills'
import { retireLocal } from './settingsSync'
import { sanitizeSplits, type Splits } from './split'

export interface Persisted { txns: Txn[]; rules: Record<string, string>; currency: string; apiKey: string; imports: ImportReport[]; customCategories: Category[]; fx: Record<string, number>; purgedUploads?: boolean; netDeposits?: Record<string, number>; swCsv?: SwCsv; bills?: Record<string, Bill>; billsGone?: Record<string, number>; home?: string; ecb?: Record<string, { rate: number; at: number }>; removedManual?: string[]; goals?: Record<string, number>; splits?: Splits; splitsGone?: Record<string, number> }
const KEY = 'spendlens:v1'

export function load(): Persisted {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? '')
    setCustomCategories(Array.isArray(p.customCategories) ? p.customCategories : [])
    return retireLocal({ txns: p.txns ?? [], rules: p.rules ?? {}, currency: p.currency ?? 'INR', apiKey: p.apiKey ?? ENV_KEY, imports: p.imports ?? [], customCategories: Array.isArray(p.customCategories) ? p.customCategories : [], fx: p.fx && typeof p.fx === 'object' ? p.fx : {}, purgedUploads: !!p.purgedUploads, netDeposits: p.netDeposits && typeof p.netDeposits === 'object' ? p.netDeposits : {}, swCsv: p.swCsv && Array.isArray(p.swCsv.records) ? p.swCsv : undefined, bills: p.bills && typeof p.bills === 'object' ? p.bills : {}, billsGone: p.billsGone && typeof p.billsGone === 'object' ? p.billsGone : {}, home: typeof p.home === 'string' ? p.home : undefined, ecb: p.ecb && typeof p.ecb === 'object' ? p.ecb : {}, removedManual: Array.isArray(p.removedManual) ? p.removedManual : [], goals: p.goals && typeof p.goals === 'object' ? p.goals : {}, ...sanitizeSplits(p.splits, p.splitsGone) })
  } catch { return { txns: [], rules: {}, currency: 'INR', apiKey: ENV_KEY, imports: [], customCategories: [], fx: {} } }
}

export function usePersisted() {
  const [s, setS] = useState<Persisted>(load)
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* quota */ } }, [s])
  return [s, setS] as const
}

const LOCALES: Record<string, string> = { INR: 'en-IN', USD: 'en-US', EUR: 'de-DE', GBP: 'en-GB', AUD: 'en-AU', CAD: 'en-CA', AED: 'en-AE', SGD: 'en-SG' }
export const CURRENCIES = Object.keys(LOCALES)
export function money(currency: string) {
  const loc = LOCALES[currency] ?? 'en-US'
  const full = new Intl.NumberFormat(loc, { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }) // exact, to the cent
  const compact = new Intl.NumberFormat(loc, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 })
  return { full: (n: number) => amt(full.format(n)), compact: (n: number) => amt(compact.format(n)) }
}
