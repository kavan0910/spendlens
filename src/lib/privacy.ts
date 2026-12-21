import { useSyncExternalStore } from 'react'

/**
 * Privacy mode: hides every amount on screen (balances, spending, holdings, quantities) for screen sharing or
 * using the app in public. Only the display is masked; stored data, CSV exports and what the assistant reads
 * are unchanged. The choice is kept in this browser.
 */
const KEY = 'spendlens:privacy'
let on = (() => { try { return localStorage.getItem(KEY) === '1' } catch { return false } })()
const subs = new Set<() => void>()
const apply = () => { if (typeof document !== 'undefined') document.documentElement.classList.toggle('privacy', on) }
apply()

export const MASK = '••••'
export const isPrivate = () => on
export function setPrivate(v: boolean) {
  on = v
  try { localStorage.setItem(KEY, v ? '1' : '0') } catch { /* private browsing: lasts for this visit */ }
  apply()
  subs.forEach(f => f())
}
export const usePrivacy = () => useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f) } }, isPrivate, () => false)

/** "-$1,234.56" → "-$••••", "$1.2K" → "$••••", "1.234,56 €" → "•••• €": the sign and currency stay, the figure goes.
 *  Always the same length, so the mask gives nothing away about size. */
export function maskAmount(s: string): string {
  return s.replace(/\d(?:[\d.,\s  ']*\d)?\s?(?:[KMBTkL]|Cr|Mio|Mrd)?\b/, MASK).replace(/\d/g, '')
}
/** Mask a formatted amount when privacy mode is on. */
export const amt = (s: string) => (on ? maskAmount(s) : s)
/** Mask a plain figure (a share count, a quantity) when privacy mode is on. */
export const fig = (s: string | number) => (on ? MASK : String(s))
/** Mask money written in free text (an assistant's answer): "$1,234", "CA$ 98.10", "€12K", "1,234.56 CAD". */
const MONEY_IN_TEXT = /((?:[A-Z]{1,3})?[$€£₹¥]\s?)\d[\d,]*(?:\.\d+)?(?:\s?[KMBkmb]\b)?|\b\d[\d,]*(?:\.\d+)?(\s?(?:CAD|USD|EUR|GBP|INR|AUD|AED|SGD|dollars?)\b)/g
export const maskText = (s: string) => (on ? s.replace(MONEY_IN_TEXT, (_m, pre?: string, post?: string) => `${pre ?? ''}${MASK}${post ?? ''}`) : s)
