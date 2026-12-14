import { fetchJson, toYahooSymbol } from './markets/yahoo.ts'

/*
 * Leveraged and inverse ETFs: research the thing the fund tracks, not the fund.
 *
 * "GraniteShares 2x Long NBIS Daily ETF" -> NBIS, 2x, long. Single-stock funds name their stock's ticker, so it is
 * read from the fund's name and confirmed on Yahoo as a real stock. Index funds whose names carry no ticker
 * (SOXL: "Semiconductor Bull 3X") come from a short list mapped to a plain ETF on the same index.
 */
export interface Underlying { fund: string; underlying: string; leverage: number; direction: 'long' | 'short'; fundName: string; source: 'name' | 'known' }
export interface SymbolInfo { name: string; type: string }

const KNOWN: Record<string, [string, number, 'long' | 'short']> = {
  SOXL: ['SOXX', 3, 'long'], SOXS: ['SOXX', 3, 'short'], USD: ['SOXX', 2, 'long'],
  TQQQ: ['QQQ', 3, 'long'], SQQQ: ['QQQ', 3, 'short'], QLD: ['QQQ', 2, 'long'], QID: ['QQQ', 2, 'short'], PSQ: ['QQQ', 1, 'short'],
  UPRO: ['SPY', 3, 'long'], SPXL: ['SPY', 3, 'long'], SSO: ['SPY', 2, 'long'], SPXU: ['SPY', 3, 'short'], SPXS: ['SPY', 3, 'short'], SDS: ['SPY', 2, 'short'], SH: ['SPY', 1, 'short'],
  UDOW: ['DIA', 3, 'long'], SDOW: ['DIA', 3, 'short'], TNA: ['IWM', 3, 'long'], TZA: ['IWM', 3, 'short'], URTY: ['IWM', 3, 'long'],
  TECL: ['XLK', 3, 'long'], TECS: ['XLK', 3, 'short'], FAS: ['XLF', 3, 'long'], FAZ: ['XLF', 3, 'short'], LABU: ['XBI', 3, 'long'], LABD: ['XBI', 3, 'short'],
  ERX: ['XLE', 2, 'long'], ERY: ['XLE', 2, 'short'], GUSH: ['XOP', 2, 'long'], DRIP: ['XOP', 2, 'short'], NUGT: ['GDX', 2, 'long'], DUST: ['GDX', 2, 'short'],
  JNUG: ['GDXJ', 2, 'long'], JDST: ['GDXJ', 2, 'short'], TMF: ['TLT', 3, 'long'], TMV: ['TLT', 3, 'short'], YINN: ['FXI', 3, 'long'], YANG: ['FXI', 3, 'short'],
  FNGU: ['FNGS', 3, 'long'], FNGD: ['FNGS', 3, 'short'], BITX: ['BTC-USD', 2, 'long'], BITU: ['BTC-USD', 2, 'long'], SBIT: ['BTC-USD', 2, 'short'], ETHU: ['ETH-USD', 2, 'long'],
  UCO: ['USO', 2, 'long'], SCO: ['USO', 2, 'short'], AGQ: ['SLV', 2, 'long'], ZSL: ['SLV', 2, 'short'], UGL: ['GLD', 2, 'long'], GLL: ['GLD', 2, 'short'],
  // Canadian leveraged ETFs
  'HQU.TO': ['QQQ', 2, 'long'], 'HQD.TO': ['QQQ', 2, 'short'], 'HSU.TO': ['SPY', 2, 'long'], 'HSD.TO': ['SPY', 2, 'short'],
}
const LEVERED = /\b\d+(?:\.\d+)?\s*x\b|\bultra(?:pro)?\b|\bbull\b|\bbear\b|\bdaily target\b|\bleveraged?\b|\binverse\b|\b(?:2|3)x\b/i
const SHORT = /\bshort\b|\bbear\b|\binverse\b|\bultrashort\b/i
// uppercase words in fund names that are not tickers
const STOP = new Set(['ETF', 'ETFS', 'II', 'III', 'IV', 'TRUST', 'DAILY', 'LONG', 'SHORT', 'BULL', 'BEAR', 'TARGET', 'SHARES', 'FUND', 'INC', 'LLC', 'LP', 'THE', 'AND', 'OF', 'NA', 'USA', 'US', 'X', 'ADR', 'CAD', 'USD', 'NAV', 'MAX', 'PRO', 'ULTRA', 'TR'])

/** Yahoo's long name and instrument type for a symbol, or null. */
export async function fetchInfo(symbol: string): Promise<SymbolInfo | null> {
  const json = await fetchJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(toYahooSymbol(symbol))}?interval=1d&range=5d`).catch(() => null)
  const m = json?.chart?.result?.[0]?.meta
  if (!m || !Number(m.regularMarketPrice)) return null
  return { name: String(m.longName || m.shortName || ''), type: String(m.instrumentType || '') }
}

/** Ticker candidates in a fund name, best first: the token right after Long/Short/Bull/Bear, then any other. */
export function candidates(name: string, fund: string): string[] {
  const out: string[] = []
  const add = (t: string | undefined) => { if (t && /^[A-Z][A-Z.]{0,5}$/.test(t) && !STOP.has(t) && t !== fund.toUpperCase() && !out.includes(t)) out.push(t) }
  for (const m of name.matchAll(/\b(?:[Ll]ong|[Ss]hort|[Bb]ull|[Bb]ear|on)\s+([A-Z][A-Z.]{0,5})\b/g)) add(m[1])
  for (const m of name.matchAll(/\b([A-Z][A-Z.]{0,5})\s+(?:bull|bear)\b/gi)) add(m[1])
  for (const m of name.matchAll(/\b([A-Z][A-Z.]{0,5})\b/g)) add(m[1])
  return out
}

/** What a leveraged/inverse fund tracks, or null when the symbol is not one (or its stock cannot be confirmed). */
export async function resolveUnderlying(symbol: string, knownName = '', info: (s: string) => Promise<SymbolInfo | null> = fetchInfo): Promise<Underlying | null> {
  const fund = symbol.toUpperCase()
  const k = KNOWN[fund]
  if (k) return { fund, underlying: k[0], leverage: k[1], direction: k[2], fundName: knownName, source: 'known' }
  let name = knownName.replace(/^.*? - /, '') // "Issuer Trust - Fund Name" -> "Fund Name"
  if (!LEVERED.test(name)) {
    const meta = await info(fund)
    if (meta && meta.type && meta.type !== 'ETF') return null // a stock is its own underlying
    name = meta?.name || name
  }
  if (!LEVERED.test(name)) return null
  const lev = Number(name.match(/(\d+(?:\.\d+)?)\s*x\b/i)?.[1]) || (/ultrapro/i.test(name) ? 3 : /ultra/i.test(name) ? 2 : 1)
  for (const t of candidates(name, fund).slice(0, 4)) {
    const meta = await info(t)
    if (meta && (meta.type === 'EQUITY' || meta.type === 'ETF' || meta.type === 'CRYPTOCURRENCY')) {
      return { fund, underlying: meta.type === 'CRYPTOCURRENCY' ? t : t.replace(/\./g, '-'), leverage: lev, direction: SHORT.test(name) ? 'short' : 'long', fundName: name, source: 'name' }
    }
  }
  return null
}

/** A rating on the underlying, turned around for a fund that bets against it. */
export function ratingForFund<R extends string>(rating: R, direction: 'long' | 'short'): R {
  if (direction === 'long') return rating
  const flip: Record<string, string> = { Buy: 'Sell', Overweight: 'Underweight', Hold: 'Hold', Underweight: 'Overweight', Sell: 'Buy', REVIEW: 'REVIEW' }
  return (flip[rating] ?? rating) as R
}
