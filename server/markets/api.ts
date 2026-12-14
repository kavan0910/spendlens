import type { IncomingMessage, ServerResponse } from 'node:http'
import { createMailer } from './mailer.ts'
import { fetchForecast, fetchTopRanks } from './forecast.ts'
import { createScanner } from './scanner.ts'
import type { MarketsStore, WatchItem } from './store.ts'
import { resolveTimeframe } from './timeframes.ts'
import { fetchCandles, fetchQuote, toYahooSymbol } from './yahoo.ts'

type Env = Record<string, string | undefined>
export interface Chart { id: string; interval: string; days: number; extendedHours?: boolean }
/** Chart presets. Yahoo caps intraday history (5m/15m ~60 days, hourly ~730), so only daily/weekly can span years. */
export const CHARTS: Chart[] = [
  { id: '5m', interval: '5m', days: 30 }, { id: '15m', interval: '15m', days: 60 }, { id: '1h', interval: '60m', days: 720, extendedHours: true },
  { id: '1y', interval: '1d', days: 365 }, { id: '3y', interval: '1d', days: 1095 }, { id: '5y', interval: '1d', days: 1825 },
  { id: '3yw', interval: '1wk', days: 1095 }, { id: '5yw', interval: '1wk', days: 1825 }, { id: '10yw', interval: '1wk', days: 3650 },
]
const SYMBOL = /^[A-Za-z0-9.\-^=]{1,16}$/
const TOP_RANKS_TTL = 24 * 3600 * 1000

export function createMarketsApi(store: MarketsStore, env: Env) {
  const mailer = createMailer(env, () => store.data.alertEmails)
  const scanner = createScanner(store, env, mailer)

  type Out = { status: number; body: unknown }
  const ok = (body: unknown): Out => ({ status: 200, body })
  const fail = (status: number, error: string): Out => ({ status, body: { error } })

  const find = (symbol: string) => store.data.watchlist.find(w => w.symbol === symbol.toUpperCase())

  async function refreshQuotes(only?: string) {
    const targets = store.data.watchlist.filter(w => !only || w.symbol === only.toUpperCase())
    // small batches so Yahoo does not rate-limit a 160+ symbol list
    for (let i = 0; i < targets.length; i += 8) {
      await Promise.all(targets.slice(i, i + 8).map(async w => {
        try {
          const q = await fetchQuote(w.yahooSymbol)
          if (q) Object.assign(w, { price: q.price, prevClose: q.prevClose, currency: q.currency, quotedAt: Date.now() })
        } catch { /* keep the last known price */ }
      }))
    }
    store.save()
  }

  let ranksBusy: Promise<void> | null = null
  const refreshRanks = (force = false) => {
    const t = store.data.topRanks
    if (!force && t.fetchedAt && t.stocks.length && Date.now() - Date.parse(t.fetchedAt) < TOP_RANKS_TTL) return Promise.resolve()
    ranksBusy ??= (async () => {
      try {
        const stocks = await fetchTopRanks()
        if (stocks.length) { store.data.topRanks = { fetchedAt: new Date().toISOString(), stocks }; store.save() }
      } finally { ranksBusy = null }
    })()
    return ranksBusy
  }

  async function route(method: string, path: string, body: any, q: URLSearchParams): Promise<Out> {
    if (method === 'GET' && path === '/status') {
      return ok({ mail: { configured: mailer.configured(), recipients: mailer.recipients().length }, scanner: scanner.status(), watchlist: store.data.watchlist.length })
    }
    if (method === 'GET' && path === '/watchlist') {
      return ok({ items: store.data.watchlist })
    }
    if (method === 'POST' && path === '/watchlist') {
      const symbol = String(body?.symbol ?? '').trim().toUpperCase()
      if (!SYMBOL.test(symbol)) return fail(400, 'Enter a ticker such as AAPL or SHOP.TO')
      if (find(symbol)) return ok({ item: find(symbol), existed: true })
      const yahooSymbol = toYahooSymbol(symbol)
      const quote = await fetchQuote(yahooSymbol).catch(() => null)
      if (!quote) return fail(404, `No market data found for ${symbol}`)
      const item: WatchItem = { symbol, yahooSymbol, name: '', type: yahooSymbol.includes('-USD') ? 'Crypto' : 'Stock', currency: quote.currency, price: quote.price, prevClose: quote.prevClose, addedAt: Date.now(), quotedAt: Date.now() }
      store.data.watchlist.unshift(item)
      store.save()
      return ok({ item })
    }
    const del = path.match(/^\/watchlist\/([^/]+)$/)
    if (method === 'DELETE' && del) {
      const symbol = decodeURIComponent(del[1]).toUpperCase()
      store.data.watchlist = store.data.watchlist.filter(w => w.symbol !== symbol)
      store.data.subscriptions = store.data.subscriptions.filter(s => s.symbol.toUpperCase() !== symbol)
      store.save()
      return ok({ ok: true })
    }
    if (method === 'POST' && path === '/watchlist/refresh') {
      await refreshQuotes(body?.symbol)
      return ok({ items: store.data.watchlist })
    }
    if (method === 'GET' && path === '/candles') {
      const symbol = (q.get('symbol') ?? '').trim().toUpperCase()
      if (!SYMBOL.test(symbol)) return fail(400, 'symbol is required')
      const chart = CHARTS.find(c => c.id === q.get('tf')) ?? CHARTS.find(c => c.id === '3y')!
      const yahooSymbol = find(symbol)?.yahooSymbol ?? toYahooSymbol(symbol)
      const series = await fetchCandles(yahooSymbol, chart.interval, chart.days, chart.extendedHours)
      if (!series || !series.candles.length) return fail(404, `No price data returned for ${symbol}`)
      return ok({ ...series, symbol, tf: chart.id })
    }
    if (method === 'GET' && path === '/forecast') {
      const symbol = (q.get('symbol') ?? '').trim().toUpperCase()
      if (!SYMBOL.test(symbol)) return fail(400, 'symbol is required')
      const forecast = await fetchForecast(symbol, q.get('exchange') ?? '')
      return forecast ? ok({ forecast }) : fail(404, `TradingView did not return forecast data for ${symbol}`)
    }
    if (method === 'GET' && path === '/signals') {
      const tf = q.get('timeframe') ?? '1d'
      const scan = store.data.scans[tf]
      return ok({ timeframe: tf, scannedAt: scan?.scannedAt ?? null, results: scan?.results ?? [], scanning: scanner.status().scanning })
    }
    if (method === 'POST' && path === '/signals/scan') {
      const ids = String(body?.timeframe ?? '').split(',').map(s => s.trim()).filter(Boolean)
      // returns immediately: a full pass over a 160 symbol list takes minutes. The client polls GET /signals.
      const already = scanner.status().scanning
      if (!already) void scanner.scanOnce(ids.length ? ids : undefined)
      return ok({ started: !already, scanning: true })
    }
    if (method === 'GET' && path === '/subscriptions') return ok({ subscriptions: store.data.subscriptions })
    if (method === 'POST' && path === '/subscriptions') {
      const symbol = String(body?.symbol ?? '').toUpperCase().trim(), timeframe = String(body?.timeframe ?? '').trim()
      if (!SYMBOL.test(symbol) || !timeframe) return fail(400, 'symbol and timeframe are required')
      if (!resolveTimeframe(timeframe, env)) return fail(400, `Alerts for ${timeframe} bars are turned off on this server`)
      store.data.subscriptions = store.data.subscriptions.filter(s => !(s.symbol.toUpperCase() === symbol && s.timeframe === timeframe))
      if (body?.enabled) store.data.subscriptions.push({ symbol, timeframe })
      store.save()
      return ok({ ok: true, symbol, timeframe, enabled: !!body?.enabled })
    }
    if (method === 'GET' && path === '/top-ranks') {
      await refreshRanks().catch(() => { /* serve the cache */ })
      const held = new Set(store.data.watchlist.map(w => w.symbol))
      return ok({ ...store.data.topRanks, stocks: store.data.topRanks.stocks.map(s => ({ ...s, onWatchlist: held.has(String(s.ticker).toUpperCase()) })) })
    }
    if (method === 'POST' && path === '/top-ranks/refresh') {
      await refreshRanks(true)
      return ok(store.data.topRanks)
    }
    if (method === 'GET' && path === '/recipients') return ok({ recipients: mailer.recipients(), custom: store.data.alertEmails !== null })
    if (method === 'POST' && path === '/recipients') {
      const list = [...new Set((Array.isArray(body?.recipients) ? body.recipients : []).map((e: unknown) => String(e).trim().toLowerCase()).filter(Boolean))] as string[]
      const bad = list.find(e => !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(e) || e.length > 254)
      if (bad) return fail(400, `"${bad}" is not a valid email address`)
      if (list.length > 10) return fail(400, 'At most 10 recipients')
      store.data.alertEmails = list
      store.save()
      return ok({ recipients: list, custom: true })
    }
    if (method === 'POST' && path === '/email/test') {
      // Test sends only go to an address already on ALERT_EMAIL_TO, never to arbitrary input
      const to = String(body?.to ?? '').trim().toLowerCase()
      const allowed = mailer.recipients().filter(r => r.toLowerCase() === to)
      if (!mailer.configured()) return fail(503, 'SMTP is not configured')
      if (!allowed.length) return fail(400, 'Add that address to the alert list first')
      const sent = await mailer.sendSignalAlert({ symbol: 'TEST', yahooSymbol: 'AAPL', price: 123.45, currency: 'USD', signalTime: Math.floor(Date.now() / 1000), signalType: body?.type === 'sell' ? 'sell' : 'buy', source: 'watchlist', timeframe: body?.timeframe === '1h' ? '1h' : '1d' }, allowed)
      return sent ? ok({ ok: true, sentTo: allowed }) : fail(502, 'The mail server did not accept the message')
    }
    return fail(404, 'Not found')
  }

  /** Node/connect-style middleware mounted at /api/markets */
  async function handler(req: IncomingMessage, res: ServerResponse, next?: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/api/markets')) { next?.(); return }
    const send = (o: Out) => { res.statusCode = o.status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o.body)) }
    const method = req.method ?? 'GET'
    const origin = req.headers.origin
    if (origin) { try { if (new URL(origin).host !== req.headers.host) return send(fail(403, 'Cross-origin requests are not allowed')) } catch { return send(fail(403, 'Bad origin')) } }
    if (method !== 'GET' && req.headers['x-spendlens'] !== '1') return send(fail(403, 'Missing X-SpendLens header'))
    try {
      let body: any = null
      if (method === 'POST') {
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(c as Buffer)
        const text = Buffer.concat(chunks).toString('utf8')
        body = text ? JSON.parse(text) : {}
      }
      send(await route(method, url.pathname.slice('/api/markets'.length) || '/', body, url.searchParams))
    } catch (e) {
      send(fail(502, (e as Error).message))
    }
  }

  return { handler, scanner, mailer }
}
