import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface WatchItem {
  symbol: string; yahooSymbol: string; name: string; type: string; currency: string
  price: number | null; prevClose: number | null; addedAt: number; quotedAt: number | null
}
export interface ScanResult { symbol: string; yahooSymbol: string; currency: string; lastSignal: { index: number; time: number; type: 'buy' | 'sell'; price: number } | null; lastPrice: number; signalCount: number; error?: string }
export interface AlertRecord { symbol: string; signalTime: number; timeframe: string; signalType: string; price: number; currency: string; source: string; notifiedAt: number }
export interface TopRank { ticker: string; name: string; rank: number; price: number; target: number; impliedUpside: number; sector: string; sectorLabel: string; consensus: string; consensusFormatted: string; smartScore: number }

export interface MarketsData {
  watchlist: WatchItem[]
  subscriptions: { symbol: string; timeframe: string }[]
  scans: Record<string, { scannedAt: string; results: ScanResult[] }>
  alerts: Record<string, AlertRecord>          // key = SYMBOL:signalTime:timeframe, so a crossover is emailed exactly once
  topRanks: { fetchedAt: string | null; stocks: TopRank[] }
  alertEmails: string[] | null                 // recipients edited in the app; null = use ALERT_EMAIL_TO from .env.local
}
export const emptyData = (): MarketsData => ({ watchlist: [], subscriptions: [], scans: {}, alerts: {}, topRanks: { fetchedAt: null, stocks: [] }, alertEmails: null })
export const alertKey = (symbol: string, time: number, tf: string) => `${symbol.toUpperCase()}:${time}:${tf}`

export interface MarketsStore { data: MarketsData; save: () => void }

/** Plain JSON file (nothing secret in it: tickers, signals, dedupe records). Pass dir = null for in-memory (tests). */
export function createMarketsStore(dir: string | null): MarketsStore {
  if (!dir) { const data = emptyData(); return { data, save() {} } }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'markets.json')
  let data = emptyData()
  let seen = 0
  const mtime = () => (existsSync(file) ? statSync(file).mtimeMs : 0)
  const reload = () => {
    if (!existsSync(file)) return
    data = { ...emptyData(), ...JSON.parse(readFileSync(file, 'utf8')) }
    seen = mtime()
  }
  reload()
  return {
    get data() { if (mtime() !== seen) reload(); return data },
    set data(v) { data = v },
    save() { const tmp = `${file}.tmp`; writeFileSync(tmp, JSON.stringify(data)); renameSync(tmp, file); seen = mtime() },
  }
}
