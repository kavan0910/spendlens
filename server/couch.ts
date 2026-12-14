import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'

/*
 * Couch Investor agent, exposed at /api/couch.
 *
 * The agent lives in its own project (default ~/Documents/Code/couch-investor-agent): a Claude Code subagent built from all
 * 2,356 videos of the YouTube investor Couch Investor (Neil), with tools for his past calls/trades (tools/history.py) and
 * live market data (tools/market.py). SpendLens runs it headlessly with the local Claude Code CLI (`claude -p --agent
 * couch-investor`), so it uses the Claude subscription signed in on this Mac; no API key is stored here.
 *
 * One run at a time. Every run is saved to server/data/couch/runs. Research only; nothing places orders.
 */
type Env = Record<string, string | undefined>
type Out = { status: number; body: unknown }
export type Verdict = 'BUY' | 'ADD' | 'HOLD' | 'TRIM' | 'SELL' | 'AVOID' | 'WATCH'
export const VERDICTS: Verdict[] = ['BUY', 'ADD', 'HOLD', 'TRIM', 'SELL', 'AVOID', 'WATCH']
export interface Holding { qty?: number; avgCost?: number | null; currency?: string; weightPct?: number | null; name?: string }
export interface CouchRun {
  id: string; symbol: string; status: 'done' | 'failed'; error: string | null
  verdict: Verdict | null; conviction: 'low' | 'medium' | 'high' | null; headline: string; bullets: string[]
  buyZone: string; whatWouldChange: string; report: string
  question: string; holding: Holding | null; startedAt: string; finishedAt: string; seconds: number; log: string[]
}
export type CouchSummary = Pick<CouchRun, 'id' | 'symbol' | 'status' | 'error' | 'verdict' | 'conviction' | 'headline' | 'startedAt' | 'finishedAt' | 'seconds'>
export interface CouchJob { id: number; symbol: string; startedAt: string; finishedAt: string | null; log: string[]; error: string | null; result: CouchRun | null }

const SYMBOL = /^[A-Z0-9.\-^=]{1,16}$/
const RUN_ID = /^[0-9TZ-]{10,40}$/
const TOOLS = ['Bash(.venv/bin/python tools/*)', 'Bash(python tools/*)', 'Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch']

/** Plain-English progress line for a tool call the agent makes. */
export function describeTool(name: string, input: any): string | null {
  if (name === 'Bash') {
    const cmd = String(input?.command ?? '')
    const parts: string[] = []
    for (const m of cmd.matchAll(/tools\/(history|market)\.py\s+(\w+)\s*([A-Z0-9.\-^=]*)/g)) {
      const [, tool, sub, arg] = m
      parts.push(tool === 'history' ? `Checked Neil's past ${sub === 'ticker' ? 'views' : sub}${arg ? ` on ${arg}` : ''}` : `Pulled market data (${sub}${arg ? ` ${arg}` : ''})`)
    }
    return parts.length ? parts.join(' · ') : 'Ran a data tool'
  }
  if (name === 'WebSearch') return `Searched the web: ${String(input?.query ?? '').slice(0, 80)}`
  if (name === 'WebFetch') return `Read a web page`
  if (name === 'Read' || name === 'Grep' || name === 'Glob') return 'Looked something up in his notes'
  return null
}

/** Pulls the final ```json block out of the agent's answer and returns it with the remaining markdown. */
export function parseAnswer(text: string): { data: any | null; report: string } {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)]
  const last = blocks.at(-1)
  if (!last) return { data: null, report: text.trim() }
  let data: any = null
  try { data = JSON.parse(last[1]) } catch { data = null }
  const report = (text.slice(0, last.index) + text.slice(last.index! + last[0].length)).trim()
  return { data, report }
}

export function promptFor(symbol: string, question: string, holding: Holding | null): string {
  const lines = [`Ticker: ${symbol}.`]
  if (holding && holding.qty) {
    const cost = holding.avgCost ? ` at an average cost of ${holding.avgCost.toFixed(2)} ${holding.currency ?? ''}`.trimEnd() : ''
    const weight = holding.weightPct != null ? `, about ${holding.weightPct.toFixed(1)}% of my portfolio` : ''
    lines.push(`I own ${holding.qty} shares${cost}${weight}.`)
  } else lines.push('I do not own it.')
  if (question) lines.push(`My question: ${question}`)
  lines.push(
    "Give Neil's verdict as of today using your normal workflow (his history, live market data, latest news).",
    'Write it in the playbook output format, concise (under 400 words), in his voice.',
    'End your answer with one fenced json block exactly like this (no text after it):',
    '```json\n{"verdict":"BUY|ADD|HOLD|TRIM|SELL|AVOID|WATCH","conviction":"low|medium|high","headline":"one sentence","bullets":["3-5 short reasons"],"buy_zone":"price range or \'\'","what_would_change_it":"one sentence"}\n```',
  )
  return lines.join('\n')
}

function findClaude(env: Env): string {
  if (env.COUCH_CLAUDE_BIN) return env.COUCH_CLAUDE_BIN
  const home = env.HOME || homedir()
  return ['/opt/homebrew/bin/claude', '/usr/local/bin/claude', join(home, '.local', 'bin', 'claude'), join(home, '.claude', 'local', 'claude')].find(p => existsSync(p)) ?? 'claude'
}

export function createCouchApi(env: Env, root = process.cwd(), deps: { spawn: typeof spawn } = { spawn }) {
  const agentDir = env.COUCH_AGENT_DIR || join(env.HOME || homedir(), 'Documents', 'Code', 'couch-investor-agent')
  const runsDir = join(root, 'server', 'data', 'couch', 'runs')
  const timeoutMs = Number(env.COUCH_TIMEOUT_MS) || 10 * 60_000
  let job: CouchJob | null = null
  let nextId = 1

  const ok = (body: unknown): Out => ({ status: 200, body })
  const fail = (status: number, error: string): Out => ({ status, body: { error } })
  const agentReady = () => existsSync(join(agentDir, '.claude', 'agents', 'couch-investor.md')) && existsSync(join(agentDir, 'tools', 'history.py'))
  // looked up on every use: Claude Code's auto-updater can swap the binary while SpendLens runs
  const cliReady = () => { const c = findClaude(env); return c === 'claude' || existsSync(c) }
  const idOf = (iso: string) => iso.replace(/[:.]/g, '-')

  function save(run: CouchRun) { mkdirSync(runsDir, { recursive: true }); writeFileSync(join(runsDir, `${run.id}.json`), JSON.stringify(run, null, 2)) }
  function all(): CouchRun[] {
    if (!existsSync(runsDir)) return []
    return readdirSync(runsDir).filter(f => f.endsWith('.json')).map(f => { try { return JSON.parse(readFileSync(join(runsDir, f), 'utf8')) as CouchRun } catch { return null } })
      .filter((r): r is CouchRun => !!r).sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
  }
  const summary = (r: CouchRun): CouchSummary => ({ id: r.id, symbol: r.symbol, status: r.status, error: r.error, verdict: r.verdict, conviction: r.conviction, headline: r.headline, startedAt: r.startedAt, finishedAt: r.finishedAt, seconds: r.seconds })

  /** Runs the agent; resolves with its final answer text. The prompt goes in on stdin, never argv. */
  function runAgent(prompt: string, onLog: (l: string) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      const args = ['-p', '--agent', 'couch-investor', '--output-format', 'stream-json', '--verbose', '--max-turns', '40', '--allowedTools', ...TOOLS]
      if (env.COUCH_MODEL) args.push('--model', env.COUCH_MODEL)
      const childEnv: Record<string, string> = { PATH: `${process.env.PATH ?? ''}:/opt/homebrew/bin:/usr/local/bin`, HOME: env.HOME || homedir(), USER: process.env.USER ?? '', LANG: process.env.LANG ?? 'en_US.UTF-8' }
      const claude = findClaude(env)
      const child = deps.spawn(claude, args, { cwd: agentDir, env: childEnv })
      let buf = '', result: string | null = null, errText = '', stderr = ''
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`The agent took longer than ${Math.round(timeoutMs / 60000)} minutes and was stopped`)) }, timeoutMs)
      child.stdout!.on('data', (d: Buffer) => {
        buf += d.toString('utf8')
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
          if (!line) continue
          let ev: any
          try { ev = JSON.parse(line) } catch { continue }
          if (ev.type === 'assistant') for (const c of ev.message?.content ?? []) { if (c.type === 'tool_use') { const s = describeTool(c.name, c.input); if (s) onLog(s) } }
          if (ev.type === 'result') { if (ev.is_error || ev.subtype !== 'success') errText = String(ev.result || ev.subtype || 'the agent failed'); else result = String(ev.result ?? '') }
        }
      })
      child.stderr!.on('data', (d: Buffer) => { stderr += d.toString('utf8') })
      child.on('error', (e: Error) => { clearTimeout(timer); reject(new Error(`Could not start Claude Code (${claude}): ${e.message}`)) })
      child.on('close', (code: number) => {
        clearTimeout(timer)
        if (result != null) resolve(result)
        else reject(new Error(errText || stderr.trim().split('\n').slice(-2).join(' ') || `Claude Code exited with code ${code}`))
      })
      child.stdin!.end(prompt)
    })
  }

  function analyze(symbol: string, question: string, holding: Holding | null): CouchJob {
    const j: CouchJob = { id: nextId++, symbol, startedAt: new Date().toISOString(), finishedAt: null, log: ['Started the Couch Investor agent'], error: null, result: null }
    job = j
    const base = { symbol, question, holding, startedAt: j.startedAt }
    runAgent(promptFor(symbol, question, holding), l => j.log.push(l)).then(text => {
      const finishedAt = new Date().toISOString()
      const { data, report } = parseAnswer(text)
      const v = String(data?.verdict ?? '').toUpperCase() as Verdict
      const conv = String(data?.conviction ?? '').toLowerCase()
      const run: CouchRun = {
        ...base, id: idOf(finishedAt), status: 'done', error: data ? null : 'The agent did not return a structured verdict; the full answer is below',
        verdict: VERDICTS.includes(v) ? v : null, conviction: (['low', 'medium', 'high'].includes(conv) ? conv : null) as CouchRun['conviction'],
        headline: String(data?.headline ?? '').slice(0, 300), bullets: Array.isArray(data?.bullets) ? data.bullets.slice(0, 6).map((b: unknown) => String(b).slice(0, 300)) : [],
        buyZone: String(data?.buy_zone ?? ''), whatWouldChange: String(data?.what_would_change_it ?? ''), report,
        finishedAt, seconds: Math.round((Date.parse(finishedAt) - Date.parse(j.startedAt)) / 1000), log: [...j.log, 'Done'],
      }
      save(run); j.result = run; j.log.push('Done'); j.finishedAt = finishedAt
    }).catch((e: Error) => {
      const finishedAt = new Date().toISOString()
      const run: CouchRun = { ...base, id: idOf(finishedAt), status: 'failed', error: e.message, verdict: null, conviction: null, headline: '', bullets: [], buyZone: '', whatWouldChange: '', report: '',
        finishedAt, seconds: Math.round((Date.parse(finishedAt) - Date.parse(j.startedAt)) / 1000), log: [...j.log, `Failed: ${e.message}`] }
      save(run); j.error = e.message; j.finishedAt = finishedAt
    })
    return j
  }

  async function route(method: string, path: string, body: any, q: URLSearchParams): Promise<Out> {
    if (method === 'GET' && path === '/health') return ok({ ready: agentReady() && cliReady(), agentReady: agentReady(), cliReady: cliReady(), agentDir, job })
    if (method === 'GET' && path === '/job') return ok({ job })
    if (method === 'GET' && path === '/runs') {
      const sym = (q.get('symbol') ?? '').toUpperCase()
      return ok({ runs: all().filter(r => !sym || r.symbol === sym).map(summary) })
    }
    if (method === 'GET' && path === '/run') {
      const id = q.get('id') ?? ''
      if (!RUN_ID.test(id)) return fail(400, 'Bad run id')
      const f = join(runsDir, `${id}.json`)
      return existsSync(f) ? ok({ run: JSON.parse(readFileSync(f, 'utf8')) }) : fail(404, 'Run not found')
    }
    if (method === 'POST' && path === '/analyze') {
      const symbol = String(body?.symbol ?? '').trim().toUpperCase()
      if (!SYMBOL.test(symbol)) return fail(400, 'Enter a ticker like NBIS or SOFI')
      if (!agentReady()) return fail(503, `Couch Investor agent not found in ${agentDir} (set COUCH_AGENT_DIR)`)
      if (!cliReady()) return fail(503, 'Claude Code CLI not found (install it or set COUCH_CLAUDE_BIN)')
      if (job && !job.finishedAt) return fail(409, `Already analysing ${job.symbol}; one run at a time`)
      const question = String(body?.question ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
      const h = body?.holding
      const holding: Holding | null = h && Number(h.qty) > 0
        ? { qty: Number(h.qty), avgCost: Number(h.avgCost) > 0 ? Number(h.avgCost) : null, currency: String(h.currency ?? '').slice(0, 5), weightPct: Number.isFinite(Number(h.weightPct)) ? Number(h.weightPct) : null, name: String(h.name ?? '').slice(0, 80) }
        : null
      return ok({ job: analyze(symbol, question, holding) })
    }
    return fail(404, 'Not found')
  }

  /** Connect-style middleware for /api/couch. Same origin and X-SpendLens rules as the trading API. */
  async function handler(req: IncomingMessage, res: ServerResponse, next?: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith('/api/couch')) { next?.(); return }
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
        for await (const c of req) { size += (c as Buffer).length; if (size > 20_000) return send(fail(413, 'Body too large')); chunks.push(c as Buffer) }
        const text = Buffer.concat(chunks).toString('utf8')
        body = text ? JSON.parse(text) : {}
      }
      send(await route(method, url.pathname.slice('/api/couch'.length) || '/', body, url.searchParams))
    } catch (e) {
      send(fail(502, (e as Error).message))
    }
  }

  return { handler, route }
}
