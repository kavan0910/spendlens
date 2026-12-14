import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createCouchApi, describeTool, parseAnswer, promptFor } from '../couch.ts'

/** A fake couch-investor-agent folder and a fake claude binary. */
function fakeSetup() {
  const root = mkdtempSync(join(tmpdir(), 'couch-'))
  const agent = join(root, 'agent')
  mkdirSync(join(agent, '.claude', 'agents'), { recursive: true }); mkdirSync(join(agent, 'tools'))
  writeFileSync(join(agent, '.claude', 'agents', 'couch-investor.md'), '---\nname: couch-investor\n---\n')
  writeFileSync(join(agent, 'tools', 'history.py'), '')
  const bin = join(root, 'claude'); writeFileSync(bin, '')
  return { root, env: { COUCH_AGENT_DIR: agent, COUCH_CLAUDE_BIN: bin, HOME: root } }
}

/** A child process that prints stream-json lines, then exits. Records argv, cwd, env and stdin. */
function fakeSpawn(lines: object[], code = 0) {
  const calls: { cmd: string; args: string[]; cwd: string; env: Record<string, string>; stdin: string }[] = []
  const spawn = vi.fn((cmd: string, args: string[], opts: { cwd: string; env: Record<string, string> }) => {
    const call = { cmd, args, cwd: opts.cwd, env: opts.env, stdin: '' }
    calls.push(call)
    const child: any = new EventEmitter()
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = vi.fn()
    child.stdin = { end: (s: string) => { call.stdin = s } }
    setTimeout(() => { for (const l of lines) child.stdout.emit('data', Buffer.from(JSON.stringify(l) + '\n')); child.emit('close', code) }, 1)
    return child
  })
  return { spawn, calls }
}
const answer = 'Neil would add here.\n\n```json\n{"verdict":"ADD","conviction":"high","headline":"Add on weakness","bullets":["Guidance raised","Below the 200-day"],"buy_zone":"$12-13","what_would_change_it":"A guidance cut"}\n```'
const stream = [
  { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: '.venv/bin/python tools/history.py ticker SOFI --last 8; .venv/bin/python tools/market.py snapshot SOFI' } }] } },
  { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'WebSearch', input: { query: 'SoFi earnings' } }] } },
  { type: 'result', subtype: 'success', is_error: false, result: answer },
]
const until = async (f: () => Promise<boolean>) => { for (let i = 0; i < 200; i++) { if (await f()) return; await new Promise(r => setTimeout(r, 5)) } throw new Error('timed out') }

describe('couch helpers', () => {
  it('parses the final json block and strips it from the report', () => {
    const { data, report } = parseAnswer(answer)
    expect(data.verdict).toBe('ADD')
    expect(report).toBe('Neil would add here.')
  })
  it('keeps the whole text when there is no json block', () => {
    expect(parseAnswer('just text')).toEqual({ data: null, report: 'just text' })
  })
  it('describes tool calls in plain words', () => {
    expect(describeTool('Bash', { command: '.venv/bin/python tools/history.py ticker NBIS' })).toBe("Checked Neil's past views on NBIS")
    expect(describeTool('Bash', { command: '.venv/bin/python tools/market.py snapshot NBIS' })).toBe('Pulled market data (snapshot NBIS)')
    expect(describeTool('WebSearch', { query: 'Nebius news' })).toBe('Searched the web: Nebius news')
  })
  it('puts the holding and question in the prompt', () => {
    const p = promptFor('SOFI', 'Add now?', { qty: 100, avgCost: 9.5, currency: 'USD', weightPct: 12.3 })
    expect(p).toContain('I own 100 shares at an average cost of 9.50 USD, about 12.3% of my portfolio.')
    expect(p).toContain('My question: Add now?')
    expect(promptFor('SOFI', '', null)).toContain('I do not own it.')
  })
})

describe('/api/couch', () => {
  it('runs the agent headlessly, saves the run and reports progress', async () => {
    const { root, env } = fakeSetup()
    const { spawn, calls } = fakeSpawn(stream)
    const api = createCouchApi(env, root, { spawn: spawn as any })
    expect(((await api.route('GET', '/health', null, new URLSearchParams())).body as any).ready).toBe(true)
    const r = await api.route('POST', '/analyze', { symbol: 'sofi', question: 'Add?', holding: { qty: 50, avgCost: 10, currency: 'USD' } }, new URLSearchParams())
    expect(r.status).toBe(200)
    await until(async () => !!((await api.route('GET', '/job', null, new URLSearchParams())).body as any).job.finishedAt)
    const job = ((await api.route('GET', '/job', null, new URLSearchParams())).body as any).job
    expect(job.error).toBeNull()
    expect(job.result).toMatchObject({ symbol: 'SOFI', status: 'done', verdict: 'ADD', conviction: 'high', buyZone: '$12-13', report: 'Neil would add here.' })
    expect(job.log).toContain("Checked Neil's past views on SOFI · Pulled market data (snapshot SOFI)")
    // headless agent run in the agent's folder; prompt on stdin, not argv
    expect(calls[0].args).toEqual(expect.arrayContaining(['-p', '--agent', 'couch-investor', '--output-format', 'stream-json']))
    expect(calls[0].cwd).toBe(env.COUCH_AGENT_DIR)
    expect(calls[0].stdin).toContain('I own 50 shares')
    expect(calls[0].args.join(' ')).not.toContain('I own 50 shares')
    const runs = ((await api.route('GET', '/runs', null, new URLSearchParams())).body as any).runs
    expect(runs).toHaveLength(1)
    const full = await api.route('GET', '/run', null, new URLSearchParams({ id: runs[0].id }))
    expect((full.body as any).run.bullets).toEqual(['Guidance raised', 'Below the 200-day'])
  })

  it('records a failed run with the error', async () => {
    const { root, env } = fakeSetup()
    const { spawn } = fakeSpawn([{ type: 'result', subtype: 'error_max_turns', is_error: true, result: '' }], 1)
    const api = createCouchApi(env, root, { spawn: spawn as any })
    await api.route('POST', '/analyze', { symbol: 'NBIS' }, new URLSearchParams())
    await until(async () => !!((await api.route('GET', '/job', null, new URLSearchParams())).body as any).job.finishedAt)
    const job = ((await api.route('GET', '/job', null, new URLSearchParams())).body as any).job
    expect(job.error).toBe('error_max_turns')
    const runs = ((await api.route('GET', '/runs', null, new URLSearchParams())).body as any).runs
    expect(runs[0]).toMatchObject({ symbol: 'NBIS', status: 'failed' })
  })

  it('validates input and allows one run at a time', async () => {
    const { root, env } = fakeSetup()
    const { spawn } = fakeSpawn(stream)
    const api = createCouchApi(env, root, { spawn: spawn as any })
    expect((await api.route('POST', '/analyze', { symbol: 'bad ticker!' }, new URLSearchParams())).status).toBe(400)
    expect((await api.route('GET', '/run', null, new URLSearchParams({ id: '../../etc' }))).status).toBe(400)
    await api.route('POST', '/analyze', { symbol: 'SOFI' }, new URLSearchParams())
    expect((await api.route('POST', '/analyze', { symbol: 'NBIS' }, new URLSearchParams())).status).toBe(409)
  })

  it('explains when the agent folder is missing', async () => {
    const { root, env } = fakeSetup()
    const api = createCouchApi({ ...env, COUCH_AGENT_DIR: join(root, 'nope') }, root, { spawn: fakeSpawn([]).spawn as any })
    const h = (await api.route('GET', '/health', null, new URLSearchParams())).body as any
    expect(h).toMatchObject({ ready: false, agentReady: false })
    expect((await api.route('POST', '/analyze', { symbol: 'SOFI' }, new URLSearchParams())).status).toBe(503)
  })
})
