import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { fetchQuote, toYahooSymbol, type Quote } from './markets/yahoo.ts'
import { fetchInfo, ratingForFund, resolveUnderlying, type Underlying } from './leverage.ts'

/*
 * Trading agents, exposed at /api/trading.
 *
 * Analysis comes from TradingAgents (github.com/TauricResearch/TradingAgents): a team of LLM agents
 * (technical, sentiment, news and fundamentals analysts, a bull/bear debate, a trader, a risk team and a
 * portfolio manager) that ends in a five-step rating: Buy, Overweight, Hold, Underweight or Sell.
 * trading/ta_bridge.py runs it in the trading venv. Its memory log (server/data/trading/agents/memory)
 * settles past calls against what the price actually did, so later runs learn from them.
 *
 * Leveraged/inverse funds (NBIL = 2x long NBIS) are researched through the stock they track (server/leverage.ts);
 * the rating is turned around for funds that bet against it.
 *
 * The paper account can follow a rating with simulated fills. Nothing here places real orders.
 */
type Env = Record<string, string | undefined>
type Out = { status: number; body: unknown }
/** A paper account, optionally seeded from the user's real holdings. Simulated fills only; nothing reaches a broker. */
export interface PaperPosition { qty: number; avgCost: number; currency: string; name?: string; fromHolding?: boolean }
export interface PaperTrade { ts: string; symbol: string; side: 'buy' | 'sell'; qty: number; price: number; currency: string; fx: number; value: number; fee: number; reason: string }
export interface PaperAccount { base: string; cash: number; startValue: number; startedAt: string; seededFrom: 'holdings' | 'empty'; positions: Record<string, PaperPosition>; trades: PaperTrade[] }
export type Rating = 'Buy' | 'Overweight' | 'Hold' | 'Underweight' | 'Sell' | 'REVIEW'
export interface Analysis {
  /** symbol asked about (the holding); ticker is what the agents analysed */
  symbol?: string; via?: Underlying | null
  ticker: string; date: string; rating: Rating; held: boolean; seconds: number; finishedAt: string
  summary: { headline: string; bullets: string[]; next: string; source: string }
  reports: Record<string, string>; settings?: Record<string, unknown>
  /** kept with every run so it can be reopened in full later */
  id?: string; status?: 'done' | 'failed'; error?: string | null; startedAt?: string; log?: string[]
  request?: { analysts: string[]; depth: number; usePortfolio: boolean; useUnderlying: boolean; portfolio: unknown }
}
/** One line per run for history lists (the full run, with every report, comes from /run). */
export interface RunSummary {
  id: string; symbol: string; ticker: string; via: Underlying | null; date: string; status: 'done' | 'failed'; error: string | null
  rating: Rating | null; actionRating: Rating | null; headline: string; startedAt: string; finishedAt: string; seconds: number; analysts: string[]; depth: number
}
export interface Job { id: number; symbol: string; kind: 'analyze'; startedAt: string; finishedAt: string | null; log: string[]; error: string | null; result: Analysis | null }
const SLIPPAGE = 0.0005 // 5 bps adverse on every simulated fill
/** How following a rating moves the paper position: target share of the account, or a fraction to sell. */
export const FOLLOW_RULE: Record<Exclude<Rating, 'REVIEW'>, { target?: number; sell?: number; words: string }> = {
  Buy: { target: 0.10, words: 'build the position up to 10% of the account' },
  Overweight: { target: 0.07, words: 'build the position up to 7% of the account' },
  Hold: { words: 'keep the position as it is' },
  Underweight: { sell: 0.5, words: 'sell half of the position' },
  Sell: { sell: 1, words: 'sell the whole position' },
}
const SYMBOL = /^[A-Z0-9.\-^=]{1,16}$/
const ANALYSTS = ['market', 'social', 'news', 'fundamentals']
const RUN_ID = /^[0-9TZ\-]{10,40}$/

export function createTradingApi(env: Env, root = process.cwd(), deps: { spawn: typeof spawn; fetchQuote?: typeof fetchQuote; fetchInfo?: typeof fetchInfo } = { spawn, fetchQuote, fetchInfo }) {
  const quoteOf = deps.fetchQuote ?? fetchQuote
  const infoOf = deps.fetchInfo ?? fetchInfo
  const dir = join(root, 'server', 'data', 'trading')
  const agentsDir = join(dir, 'agents')
  const engineDir = join(root, 'trading')
  const python = env.TRADING_PYTHON || join(engineDir, '.venv', 'bin', 'python')
  const bridge = join(engineDir, 'ta_bridge.py')
  const googleKey = env.GOOGLE_API_KEY || env.GEMINI_API_KEY || env.VITE_GEMINI_API_KEY
  const provider = env.TRADINGAGENTS_LLM_PROVIDER || (googleKey ? 'google' : null)
  const hasKey = () => !!provider && (provider === 'google' ? !!googleKey : provider === 'ollama' || provider === 'openai_compatible' || !!env[`${provider.toUpperCase()}_API_KEY`])
  let job: Job | null = null
  let nextId = 1

  const ok = (body: unknown): Out => ({ status: 200, body })
  const fail = (status: number, error: string): Out => ({ status, body: { error } })
  const ready = () => existsSync(python) && existsSync(bridge)

  /** Runs the bridge with a JSON request on stdin; resolves with its final JSON line. Secrets travel in the env, never argv. */
  function agents(request: unknown, onLine?: (l: string) => void, timeoutMs = 40 * 60_000): Promise<any> {
    return new Promise((resolve, reject) => {
      const childEnv: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', PYTHONUNBUFFERED: '1', TRADINGAGENTS_NO_UPDATE_CHECK: '1' }
      if (googleKey) childEnv.GOOGLE_API_KEY = googleKey
      for (const [k, v] of Object.entries(env)) if (v && (/^TRADINGAGENTS_/.test(k) || /^GONKA_(MODEL|DEEP_MODEL|BASE_URL)$/.test(k) || /^(OPENAI|ANTHROPIC|XAI|DEEPSEEK|OPENROUTER|GROQ|MISTRAL|GONKA|FRED)_API_KEY$/.test(k))) childEnv[k] = v
      const child = deps.spawn(python, [bridge], { cwd: engineDir, env: childEnv })
      let out = '', err = '', buf = ''
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
      child.stdout!.on('data', (d: Buffer) => {
        out += d; buf += d
        let i
        while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.startsWith('PROGRESS ')) onLine?.(line.slice(9)) }
      })
      child.stderr!.on('data', (d: Buffer) => { err += d; if (err.length > 200_000) err = err.slice(-100_000) })
      child.on('error', e => { clearTimeout(timer); reject(e) })
      child.on('close', () => {
        clearTimeout(timer)
        const last = out.trim().split('\n').pop() ?? ''
        try {
          const j = JSON.parse(last)
          j.error ? reject(new Error(friendly(j.error))) : resolve(j)
        } catch { reject(new Error(friendly(err.trim().split('\n').pop() || 'The trading agents stopped without a result'))) }
      })
      child.stdin?.end(JSON.stringify(request))
    })
  }
  const friendly = (e: string) => /API key|PERMISSION_DENIED|401|403/i.test(e) ? `The AI provider refused the key (${e.slice(0, 120)})`
    : /429|RESOURCE_EXHAUSTED|quota/i.test(e) ? 'The AI provider is rate-limiting this key right now. Try again in a few minutes.'
    : /503|UNAVAILABLE|overloaded|high demand/i.test(e) ? "Google's AI model is overloaded right now (it kept saying busy after several retries). Try again in a few minutes." : e

  // ---------- saved analyses ----------
  // Every run is kept, one file each: runs/<SYMBOL>/<run id>.json, under the symbol asked about, so a holding
  // (NBIL) keeps its own history even though NBIS was analysed. Nothing is trimmed or overwritten.
  const runsRoot = join(agentsDir, 'runs')
  const runDir = (s: string) => join(runsRoot, s)
  const idOf = (iso: string) => iso.replace(/[:.]/g, '-')
  /** Older builds kept up to 10 runs per symbol in runs/<SYMBOL>.json; move them into per-run files once. */
  function migrate(s: string) {
    const legacy = join(runsRoot, `${s}.json`)
    if (!existsSync(legacy)) return
    try {
      const list: Analysis[] = JSON.parse(readFileSync(legacy, 'utf8'))
      mkdirSync(runDir(s), { recursive: true })
      for (const a of list) { const id = idOf(a.finishedAt); writeFileSync(join(runDir(s), `${id}.json`), JSON.stringify({ ...a, id, symbol: a.symbol ?? s, status: a.status ?? 'done' })) }
      renameSync(legacy, `${legacy}.migrated`)
    } catch { /* leave it; reading falls back to nothing */ }
  }
  const symbolsWithRuns = () => {
    if (!existsSync(runsRoot)) return []
    for (const f of readdirSync(runsRoot).filter(f => f.endsWith('.json'))) migrate(f.slice(0, -5))
    return readdirSync(runsRoot, { withFileTypes: true }).filter(d => d.isDirectory() && SYMBOL.test(d.name)).map(d => d.name)
  }
  const readRun = (s: string, id: string): Analysis | null => { try { return JSON.parse(readFileSync(join(runDir(s), `${id}.json`), 'utf8')) } catch { return null } }
  /** Every run for a symbol, newest first (full records). */
  const history = (s: string): Analysis[] => {
    migrate(s)
    if (!existsSync(runDir(s))) return []
    return readdirSync(runDir(s)).filter(f => f.endsWith('.json')).sort().reverse().map(f => readRun(s, f.slice(0, -5))).filter((a): a is Analysis => !!a)
  }
  const lastDone = (s: string) => history(s).find(a => (a.status ?? 'done') === 'done')
  const saveRun = (key: string, a: Analysis) => { mkdirSync(runDir(key), { recursive: true }); writeFileSync(join(runDir(key), `${a.id}.json`), JSON.stringify(a)) }
  const summaryOf = (key: string, a: Analysis): RunSummary => ({
    id: a.id ?? idOf(a.finishedAt), symbol: a.symbol ?? key, ticker: a.ticker, via: a.via ?? null, date: a.date, status: a.status ?? 'done', error: a.error ?? null,
    rating: a.status === 'failed' ? null : a.rating, actionRating: a.status === 'failed' ? null : actionable(a), headline: a.summary?.headline ?? '',
    startedAt: a.startedAt ?? a.finishedAt, finishedAt: a.finishedAt, seconds: a.seconds ?? 0, analysts: a.request?.analysts ?? [], depth: a.request?.depth ?? 1,
  })
  /** The rating to act on for the symbol asked about: flipped when a fund bets against the stock analysed. */
  const actionable = (a: Analysis) => ratingForFund(a.rating, a.via?.direction ?? 'long')
  const latestAll = () => {
    const d = join(agentsDir, 'runs')
    if (!existsSync(d)) return {}
    const out: Record<string, { rating: Rating; analysed: Rating; ticker: string; via: Underlying | null; date: string; finishedAt: string; headline: string }> = {}
    for (const key of symbolsWithRuns()) {
      const h = lastDone(key)
      if (h) out[key] = { rating: actionable(h), analysed: h.rating, ticker: h.ticker, via: h.via ?? null, date: h.date, finishedAt: h.finishedAt, headline: h.summary?.headline ?? '' }
    }
    return out
  }
  const underCache = new Map<string, { at: number; u: Underlying | null }>()
  async function underlyingOf(sym: string, name = ''): Promise<Underlying | null> {
    const hit = underCache.get(sym)
    if (hit && Date.now() - hit.at < 24 * 3600_000) return hit.u
    const u = await resolveUnderlying(sym, name, infoOf).catch(() => null)
    underCache.set(sym, { at: Date.now(), u })
    return u
  }

  function start(symbol: string, work: (j: Job) => Promise<Analysis>): Job {
    const j: Job = { id: nextId++, symbol, kind: 'analyze', startedAt: new Date().toISOString(), finishedAt: null, log: [], error: null, result: null }
    job = j
    work(j).then(r => { j.result = r }, e => { j.error = (e as Error).message }).finally(() => { j.finishedAt = new Date().toISOString() })
    return j
  }
  const today = () => new Date().toISOString().slice(0, 10)

  // ---------- paper portfolio ----------
  const acctFile = () => join(dir, 'portfolio.json')
  const loadAcct = (): PaperAccount | null => { try { return JSON.parse(readFileSync(acctFile(), 'utf8')) } catch { return null } }
  const saveAcct = (a: PaperAccount) => { mkdirSync(dir, { recursive: true }); writeFileSync(acctFile(), JSON.stringify(a, null, 1)) }
  const quoteCache = new Map<string, { at: number; q: Quote | null }>()
  async function quote(sym: string): Promise<Quote | null> {
    const hit = quoteCache.get(sym)
    if (hit && Date.now() - hit.at < 60_000) return hit.q
    const q = await quoteOf(toYahooSymbol(sym)).catch(() => null)
    quoteCache.set(sym, { at: Date.now(), q })
    return q
  }
  /** Units of `base` per 1 unit of `ccy` (Yahoo FX pair). */
  async function fx(ccy: string, base: string): Promise<number | null> {
    if (!ccy || ccy === base) return 1
    const q = await quote(`${ccy}${base}=X`)
    return q?.price ?? null
  }
  async function valuation(a: PaperAccount) {
    const syms = Object.keys(a.positions)
    const quotes: Record<string, Quote | null> = {}
    await Promise.all(syms.map(async s => { quotes[s] = await quote(s) }))
    const rates: Record<string, number> = {}
    for (const c of new Set(syms.map(s => quotes[s]?.currency ?? a.positions[s].currency))) { const r = await fx(c, a.base); if (r) rates[c] = r }
    let invested = 0, day = 0
    const rows = syms.map(s => {
      const p = a.positions[s], qt = quotes[s], ccy = qt?.currency ?? p.currency, r = rates[ccy] ?? null
      const price = qt?.price ?? null
      const value = price != null && r != null ? p.qty * price * r : null
      if (value != null) invested += value
      if (qt?.prevClose && r != null) day += p.qty * (qt.price - qt.prevClose) * r
      return { symbol: s, ...p, currency: ccy, price, prevClose: qt?.prevClose ?? null, fx: r, value,
        pl: price != null && r != null ? p.qty * (price - p.avgCost) * r : null, plPct: price != null && p.avgCost > 0 ? price / p.avgCost - 1 : null }
    })
    const equity = a.cash + invested
    return { account: a, positions: rows, totals: { cash: a.cash, invested, equity, day, pl: equity - a.startValue, plPct: a.startValue > 0 ? equity / a.startValue - 1 : null } }
  }
  async function fill(a: PaperAccount, symbol: string, side: 'buy' | 'sell', qtyIn: number, reason: string): Promise<PaperTrade> {
    const qt = await quote(symbol)
    if (!qt) throw new Error(`No price available for ${symbol} right now`)
    const r = await fx(qt.currency, a.base)
    if (r == null) throw new Error(`No ${qt.currency}/${a.base} exchange rate available`)
    const pos = a.positions[symbol]
    let qty = Math.floor(qtyIn * 10000) / 10000
    if (!(qty > 0)) throw new Error('Quantity must be more than zero')
    const price = qt.price * (side === 'buy' ? 1 + SLIPPAGE : 1 - SLIPPAGE)
    if (side === 'sell') {
      if (!pos || pos.qty <= 0) throw new Error(`You have no paper ${symbol} to sell`)
      qty = Math.min(qty, pos.qty)
      a.cash += qty * price * r
      pos.qty = Math.round((pos.qty - qty) * 10000) / 10000
      if (pos.qty <= 0) delete a.positions[symbol]
    } else {
      const cost = qty * price * r
      if (cost > a.cash + 1e-6) throw new Error(`Not enough paper cash: need ${cost.toFixed(2)} ${a.base}, have ${a.cash.toFixed(2)}`)
      a.cash -= cost
      const cur = pos ?? { qty: 0, avgCost: 0, currency: qt.currency }
      cur.avgCost = (cur.qty * cur.avgCost + qty * price) / (cur.qty + qty)
      cur.qty = Math.round((cur.qty + qty) * 10000) / 10000
      cur.currency = qt.currency
      a.positions[symbol] = cur
    }
    const t: PaperTrade = { ts: new Date().toISOString(), symbol, side, qty, price, currency: qt.currency, fx: r, value: qty * price * r, fee: qty * qt.price * SLIPPAGE * r, reason }
    a.trades.unshift(t)
    a.trades = a.trades.slice(0, 500)
    return t
  }
  async function portfolioRoute(method: string, path: string, body: any): Promise<Out | null> {
    if (method === 'GET' && path === '/portfolio') { const a = loadAcct(); return ok(a ? await valuation(a) : { account: null }) }
    if (method === 'POST' && path === '/portfolio/seed') {
      const base = /^[A-Z]{3}$/.test(String(body?.base)) ? String(body.base) : 'CAD'
      let cash = Math.max(0, Number(body?.cash) || 0)
      for (const c of (Array.isArray(body?.cashLines) ? body.cashLines.slice(0, 50) : [])) {
        const amt = Number(c?.amount), ccy = String(c?.currency || base).toUpperCase().slice(0, 3)
        if (!(amt > 0)) continue
        const r = await fx(ccy, base)
        if (r) cash += amt * r
      }
      const list = Array.isArray(body?.positions) ? body.positions.slice(0, 200) : []
      const positions: Record<string, PaperPosition> = {}
      for (const p of list) {
        const sym = String(p?.symbol ?? '').trim().toUpperCase(), qty = Number(p?.qty), avg = Number(p?.avgCost)
        if (!SYMBOL.test(sym) || !(qty > 0)) continue
        const prev = positions[sym]
        const cost = Number.isFinite(avg) && avg > 0 ? avg : 0
        positions[sym] = prev ? { ...prev, avgCost: (prev.qty * prev.avgCost + qty * cost) / (prev.qty + qty), qty: prev.qty + qty } : { qty, avgCost: cost, currency: String(p?.currency || 'USD').toUpperCase().slice(0, 3), name: String(p?.name ?? '').slice(0, 80), fromHolding: true }
      }
      for (const [sym, p] of Object.entries(positions)) if (!(p.avgCost > 0)) { const qt = await quote(sym); if (qt) { p.avgCost = qt.price; p.currency = qt.currency } }
      const a: PaperAccount = { base, cash, startValue: 0, startedAt: new Date().toISOString(), seededFrom: list.length ? 'holdings' : 'empty', positions, trades: [] }
      const v = await valuation(a)
      a.startValue = v.totals.equity
      saveAcct(a)
      return ok(await valuation(a))
    }
    if (method === 'POST' && path === '/portfolio/reset') { const a = loadAcct(); if (a) { const stamp = new Date().toISOString().replace(/[:.]/g, '-'); renameSync(acctFile(), join(dir, `portfolio.${stamp}.bak.json`)) } return ok({ account: null }) }
    const a = loadAcct()
    if (path.startsWith('/portfolio/') && !a) return fail(404, 'Start a paper account first')
    if (method === 'POST' && path === '/portfolio/order') {
      const sym = String(body?.symbol ?? '').trim().toUpperCase(), side = body?.side
      if (!SYMBOL.test(sym)) return fail(400, 'Enter a valid ticker')
      if (side !== 'buy' && side !== 'sell') return fail(400, 'Side must be buy or sell')
      try { const t = await fill(a!, sym, side, Number(body?.qty), String(body?.reason || 'Manual order').slice(0, 120)); saveAcct(a!); return ok({ trade: t, ...(await valuation(a!)) }) }
      catch (e) { return fail(400, (e as Error).message) }
    }
    if (method === 'POST' && path === '/portfolio/follow') {
      const sym = String(body?.symbol ?? '').trim().toUpperCase()
      if (!SYMBOL.test(sym)) return fail(400, 'Enter a valid ticker')
      const last = lastDone(sym)
      if (!last) return fail(409, `Ask the agents about ${sym} first`)
      const rating = actionable(last)
      if (rating === 'REVIEW') return fail(409, 'The last analysis had no clear rating. Run it again.')
      const rule = FOLLOW_RULE[rating]
      const tag = last.via ? `Followed the agents' ${last.rating} on ${last.ticker} from ${last.date}${last.via.direction === 'short' ? `, flipped to ${rating} because ${sym} bets against it` : ''}`
        : `Followed the agents' ${rating} rating from ${last.date}`
      const held = a!.positions[sym]?.qty ?? 0
      let trade: PaperTrade | null = null, note = ''
      try {
        if (rule.sell) {
          if (held > 0) trade = await fill(a!, sym, 'sell', rule.sell >= 1 ? held : Math.floor(held * rule.sell * 10000) / 10000, `${tag}: ${rule.words}`)
          else note = `Nothing to sell: you hold no paper ${sym}.`
        } else if (rule.target) {
          const v = await valuation(a!)
          const qt = await quote(sym), r = qt ? await fx(qt.currency, a!.base) : null
          if (!qt || !r) throw new Error(`No price for ${sym}`)
          const have = held * qt.price * r, want = v.totals.equity * rule.target
          if (have >= want * 0.98) note = `Already about ${Math.round(have / v.totals.equity * 100)}% of the account, at or above the ${Math.round(rule.target * 100)}% a ${rating} rating asks for. Nothing to do.`
          else {
            let qty = Math.min(want - have, a!.cash * 0.995) / (qt.price * (1 + SLIPPAGE) * r)
            qty = Math.floor(qty * 10000) / 10000
            if (!(qty > 0)) throw new Error(`Not enough paper cash to follow this ${rating} rating`)
            trade = await fill(a!, sym, 'buy', qty, `${tag}: ${rule.words}`)
          }
        } else note = `${rating}: ${rule.words}. Nothing to do.`
      } catch (e) { return fail(400, (e as Error).message) }
      if (trade) saveAcct(a!)
      return ok({ trade, note, analysis: { rating, analysed: last.rating, ticker: last.ticker, date: last.date }, ...(await valuation(a!)) })
    }
    return null
  }

  async function route(method: string, path: string, body: any, q: URLSearchParams): Promise<Out> {
    if (method === 'GET' && path === '/health') return ok({ ready: ready(), provider, keyReady: hasKey(), job, latest: latestAll(), followRule: FOLLOW_RULE })
    if (method === 'GET' && path === '/job') return ok({ job })
    if (path === '/portfolio' || path.startsWith('/portfolio/')) { const r = await portfolioRoute(method, path, body); if (r) return r }
    if (method === 'GET' && path === '/latest') return ok({ latest: latestAll() })
    if (method === 'GET' && path === '/runs') return ok({ runs: symbolsWithRuns().flatMap(k => history(k).map(a => summaryOf(k, a))).sort((a, b) => b.finishedAt.localeCompare(a.finishedAt)) })

    const symbol = String(body?.symbol ?? q.get('symbol') ?? '').trim().toUpperCase()
    if (!SYMBOL.test(symbol)) return fail(400, 'Enter a valid ticker, like AAPL, SHOP.TO or BTC-USD')
    if (method === 'GET' && path === '/analysis') { const h = history(symbol); return ok({ symbol, latest: h.find(a => (a.status ?? 'done') === 'done') ?? null, runs: h.map(a => summaryOf(symbol, a)) }) }
    if (method === 'GET' && path === '/run') {
      const id = String(q.get('id') ?? '')
      if (!RUN_ID.test(id)) return fail(400, 'Bad run id')
      migrate(symbol)
      const a = readRun(symbol, id)
      return a ? ok({ run: a }) : fail(404, 'That run was not found')
    }
    if (method === 'GET' && path === '/underlying') return ok({ symbol, underlying: await underlyingOf(symbol, loadAcct()?.positions[symbol]?.name ?? '') })
    if (method === 'POST' && path === '/analyze') {
      if (!ready()) return fail(503, 'The trading agents are not installed. Run: trading/.venv/bin/pip install -r trading/requirements.txt')
      if (!hasKey()) return fail(503, 'Add an AI key (GEMINI_API_KEY, or set TRADINGAGENTS_LLM_PROVIDER with its key) so the agents can think')
      if (job && !job.finishedAt) return fail(409, `The agents are already working on ${job.symbol}`)
      const analysts = Array.isArray(body?.analysts) ? body.analysts.filter((x: unknown) => ANALYSTS.includes(String(x))) : ANALYSTS
      if (!analysts.length) return fail(400, 'Pick at least one analyst')
      const depth = Math.max(1, Math.min(3, Math.round(Number(body?.depth) || 1)))
      // the agents see only what they need: cash and the paper position in this one symbol
      const stored = loadAcct()
      const acct = body?.usePortfolio === false ? null : stored
      const pos = acct?.positions[symbol]
      const via = body?.useUnderlying === false ? null : await underlyingOf(symbol, stored?.positions[symbol]?.name ?? '')
      const target = via?.underlying ?? symbol
      return ok({ job: start(symbol, async j => {
        if (via) j.log.push(`${symbol} is a ${via.leverage}x ${via.direction === 'long' ? 'long' : 'short (inverse)'} fund on ${target}, so the agents research ${target} itself`)
        let positions: { ticker: string; quantity: number; average_price?: number }[] = []
        if (pos && !via) positions = [{ ticker: symbol, quantity: pos.qty, average_price: pos.avgCost }]
        else if (pos && via) {
          // the same exposure, in shares of the stock: fund value x leverage / stock price (negative for inverse funds)
          const [fq, uq] = await Promise.all([quote(symbol), quote(target)])
          const [fr, ur] = await Promise.all([fq ? fx(fq.currency, acct!.base) : null, uq ? fx(uq.currency, acct!.base) : null])
          if (fq && uq && fr && ur) {
            const units = (pos.qty * fq.price * fr * via.leverage) / (uq.price * ur) * (via.direction === 'short' ? -1 : 1)
            positions = [{ ticker: target, quantity: Math.round(units * 10000) / 10000 }]
          }
        }
        const portfolio = acct ? { cash: Math.round(acct.cash * 100) / 100, currency: acct.base, positions } : null
        j.log.push(!portfolio ? 'Running without your portfolio'
          : positions.length ? (via ? `Telling the agents your ${+pos!.qty.toFixed(4)} ${symbol} is like holding ${Math.abs(positions[0].quantity).toFixed(2)} ${target} shares${via.direction === 'short' ? ' short' : ''}` : `Telling the agents you hold ${+pos!.qty.toFixed(4)} ${symbol} in the paper account`)
          : `Telling the agents you hold no ${target} yet`)
        const request = { analysts, depth, usePortfolio: body?.usePortfolio !== false, useUnderlying: body?.useUnderlying !== false, portfolio }
        try {
          const r = await agents({ ticker: target, date: today(), analysts, depth, portfolio, dataDir: agentsDir }, l => j.log.push(l))
          const finishedAt = new Date().toISOString()
          const a: Analysis = { ...r, symbol, via, finishedAt, id: idOf(finishedAt), status: 'done', error: null, startedAt: j.startedAt, log: [...j.log], request }
          saveRun(symbol, a)
          return a
        } catch (e) {
          // failed runs are kept too, with their steps and error, so the history is complete
          const finishedAt = new Date().toISOString()
          saveRun(symbol, { ticker: target, symbol, via, date: today(), rating: 'REVIEW', held: !!pos, seconds: Math.round((Date.parse(finishedAt) - Date.parse(j.startedAt)) / 1000), finishedAt,
            summary: { headline: 'The run stopped before the agents decided', bullets: [], next: '', source: 'rule' }, reports: {},
            id: idOf(finishedAt), status: 'failed', error: (e as Error).message, startedAt: j.startedAt, log: [...j.log], request })
          throw e
        }
      }) })
    }
    return fail(404, 'Not found')
  }

  /** Connect-style middleware for /api/trading. Same origin and X-SpendLens rules as the markets API. */
  async function handler(req: IncomingMessage, res: ServerResponse, next?: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/api/trading')) { next?.(); return }
    const send = (o: Out) => { res.statusCode = o.status; res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(o.body)) }
    const method = req.method ?? 'GET'
    const origin = req.headers.origin
    if (origin) { try { if (new URL(origin).host !== req.headers.host) return send(fail(403, 'Cross-origin requests are not allowed')) } catch { return send(fail(403, 'Bad origin')) } }
    if (method !== 'GET' && req.headers['x-spendlens'] !== '1') return send(fail(403, 'Missing X-SpendLens header'))
    try {
      let body: any = null
      if (method === 'POST') {
        const chunks: Buffer[] = []
        let size = 0
        for await (const c of req) { size += (c as Buffer).length; if (size > 100_000) return send(fail(413, 'Body too large')); chunks.push(c as Buffer) }
        const text = Buffer.concat(chunks).toString('utf8')
        body = text ? JSON.parse(text) : {}
      }
      send(await route(method, url.pathname.slice('/api/trading'.length) || '/', body, url.searchParams))
    } catch (e) {
      send(fail(502, (e as Error).message))
    }
  }

  return { handler, route }
}
