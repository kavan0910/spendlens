/**
 * Server-side MA Emperor watchlist scanner. Every pass it runs the indicator over each watchlist symbol on every active timeframe,
 * stores the full result as a snapshot for the Signals tab, and emails a fresh MA13/MA21 crossover (buy or sell) exactly once per
 * symbol + bar + timeframe (the alert record survives restarts).
 */
import { lookup } from 'node:dns/promises'
import { computeEmperor, DEFAULT_EMPEROR_SETTINGS } from '../../src/lib/markets/indicators.ts'
import { createMailer } from './mailer.ts'
import { alertKey, type MarketsStore, type ScanResult } from './store.ts'
import { activeTimeframes, resolveTimeframe, type ScanTimeframe } from './timeframes.ts'
import { fetchCandles } from './yahoo.ts'

type Env = Record<string, string | undefined>
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export function createScanner(store: MarketsStore, env: Env, mailer: ReturnType<typeof createMailer>) {
  const INTERVAL = Number(env.SCAN_INTERVAL_MS || 15 * 60 * 1000)
  const SPACING = Number(env.SCAN_REQUEST_SPACING_MS || 500)
  const TICK = Number(env.SCAN_TICK_MS || 30 * 1000)
  let scanning = false
  let lastStart = 0
  let lastSummary: { at: string; scanned: number; alerts: number } | null = null

  async function waitForNetwork(timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      try { await lookup('query1.finance.yahoo.com'); return true }
      catch { if (Date.now() >= deadline) return false; await sleep(2000) }
    }
  }

  /** Candles for one symbol; drops the still-forming bar when the timeframe asks (intraday crosses can reverse mid-bar). */
  async function candlesFor(yahooSymbol: string, tf: ScanTimeframe) {
    const s = await fetchCandles(yahooSymbol, tf.interval, tf.lookbackDays)
    if (!s) return null
    const candles = s.candles.map(c => ({ time: c.time, close: c.close }))
    if (tf.dropUnclosedBar && candles.length && candles[candles.length - 1].time + tf.barSeconds > Date.now() / 1000) candles.pop()
    return { currency: s.currency, candles }
  }

  async function evaluate(symbol: string, yahooSymbol: string, tf: ScanTimeframe, subs: Set<string>) {
    const data = await candlesFor(yahooSymbol, tf)
    if (!data || data.candles.length === 0) {
      return { result: { symbol, yahooSymbol, currency: 'USD', lastSignal: null, lastPrice: 0, signalCount: 0, error: 'No data' } as ScanResult, alerted: false }
    }
    const { signals } = computeEmperor(data.candles, DEFAULT_EMPEROR_SETTINGS)
    const last = signals.length ? signals[signals.length - 1] : null
    const result: ScanResult = { symbol, yahooSymbol, currency: data.currency, lastSignal: last, lastPrice: data.candles[data.candles.length - 1].close, signalCount: signals.length }
    if (!last) return { result, alerted: false }
    if (Date.now() / 1000 - last.time > tf.freshMaxAgeSec) return { result, alerted: false }
    // Daily alerts cover the whole watchlist; other intervals only email symbols the user switched on in Charts.
    // Checked before the dedupe record so subscribing while a cross is still fresh emails it on the next pass.
    if (tf.id !== '1d' && !subs.has(`${symbol.toUpperCase()}:${tf.id}`)) return { result, alerted: false }
    const key = alertKey(symbol, last.time, tf.id)
    if (store.data.alerts[key]) return { result, alerted: false }

    const alert = { symbol, yahooSymbol, price: last.price, currency: data.currency, signalTime: last.time, signalType: last.type, source: 'watchlist' as const, timeframe: tf.id }
    let sent = false
    if (mailer.configured()) {
      try { sent = await mailer.sendSignalAlert(alert) } catch (e) { console.warn(`[scanner] ${symbol} (${tf.id}) email failed:`, (e as Error).message) }
    }
    // A transient SMTP failure must not swallow the alert; with email intentionally off, record it anyway
    if (sent || !mailer.configured()) {
      store.data.alerts[key] = { symbol: symbol.toUpperCase(), signalTime: last.time, timeframe: tf.id, signalType: last.type, price: last.price, currency: data.currency, source: 'watchlist', notifiedAt: Date.now() }
      store.save()
    }
    console.log(`[scanner] ${last.type.toUpperCase()} ${symbol} (${tf.label}) @ ${last.price.toFixed(2)} ${data.currency}${sent ? ' emailed' : ' logged (email not configured or not sent)'}`)
    return { result, alerted: true }
  }

  /** One full pass. `ids` restricts the timeframes (default: all active). */
  async function scanOnce(ids?: string[]) {
    if (scanning) return { skipped: true as const }
    scanning = true
    lastStart = Date.now()
    const started = Date.now()
    const tfs = ids?.length ? ids.map(id => resolveTimeframe(id, env)).filter((t): t is ScanTimeframe => !!t) : activeTimeframes(env)
    let scanned = 0, alerts = 0
    try {
      const universe = store.data.watchlist.map(w => ({ symbol: w.symbol.toUpperCase(), yahooSymbol: w.yahooSymbol || w.symbol }))
      const subs = new Set(store.data.subscriptions.map(s => `${s.symbol.toUpperCase()}:${s.timeframe}`))
      let req = 0
      for (const tf of tfs) {
        const snapshot: ScanResult[] = []
        for (const { symbol, yahooSymbol } of universe) {
          if (req++ > 0) await sleep(SPACING)   // throttle: Yahoo 429s bursts
          scanned++
          try {
            const { result, alerted } = await evaluate(symbol, yahooSymbol, tf, subs)
            snapshot.push(result)
            if (alerted) alerts++
          } catch (e) {
            console.warn(`[scanner] ${symbol} (${tf.id}) scan failed:`, (e as Error).message)
            snapshot.push({ symbol, yahooSymbol, currency: 'USD', lastSignal: null, lastPrice: 0, signalCount: 0, error: (e as Error).message || 'Scan failed' })
          }
        }
        // A rate-limited upstream can return nothing usable: keep the last good feed rather than replacing it with an empty one
        if (snapshot.some(r => !r.error && r.lastPrice > 0) || snapshot.length === 0) {
          store.data.scans[tf.id] = { scannedAt: new Date().toISOString(), results: snapshot }
          store.save()
        } else console.warn(`[scanner] ${tf.id} returned no usable market data, keeping the previous snapshot`)
      }
    } catch (e) {
      console.error('[scanner] scan aborted:', (e as Error).message)
    } finally { scanning = false }
    lastSummary = { at: new Date().toISOString(), scanned, alerts }
    console.log(`[scanner] ${scanned} symbol scans, ${alerts} new alert(s) in ${Date.now() - started}ms`)
    return { scanned, alerts }
  }

  /**
   * Wall-clock scheduler, deliberately not setInterval: macOS suspends Node's monotonic clock while asleep, so an interval timer
   * resumes with its full remaining delay after wake. Ticking often and comparing real time makes a catch-up scan run within
   * ~TICK of waking.
   */
  function start() {
    if (!mailer.configured()) console.log('[scanner] SMTP not configured: signals will be logged but not emailed (see .env.example)')
    else mailer.verify().catch(() => {})
    let ticking = false
    const tick = async () => {
      if (ticking || scanning) return
      const elapsed = Date.now() - lastStart
      if (elapsed < INTERVAL) return
      ticking = true
      try {
        if ((!lastStart || elapsed > INTERVAL * 2) && !(await waitForNetwork())) { console.warn('[scanner] network unreachable, retrying next tick'); return }
        await scanOnce()
      } finally { ticking = false }
    }
    setTimeout(() => void tick(), 10_000)
    const timer = setInterval(() => void tick(), TICK)
    console.log(`[scanner] started: ${activeTimeframes(env).map(t => t.label).join(' + ')} every ${Math.round(INTERVAL / 60000)} min (watchlist only)`)
    return () => clearInterval(timer)
  }

  return { scanOnce, start, status: () => ({ scanning, last: lastSummary, timeframes: activeTimeframes(env).map(t => t.id), intervalMin: Math.round(INTERVAL / 60000) }) }
}
