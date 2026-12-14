import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDemo } from '../demo.ts'
import { acquireLock, appendLog, buildPlist, LABEL, parseTime, plistPath, readLog, releaseLock } from '../schedule.ts'
import { createStore, type Item } from '../store.ts'
import { formatReport, runSyncJob } from '../sync.ts'

const demoItem = (id: string, key: 'bank' | 'card'): Item => ({
  id, provider: 'demo', institution: { name: key === 'bank' ? 'Demo Bank' : 'Demo Card', id: null }, accounts: [], cursor: null, txns: {},
  createdAt: 1, lastSync: null, status: 'new', error: null, demo: { key, calls: 0 },
})
const NOW = new Date('2026-06-15T12:00:00').getTime()
const deps = () => {
  const store = createStore(null)
  store.data.items.a = demoItem('a', 'bank')
  store.data.items.b = demoItem('b', 'card')
  return { store, plaid: null, demo: createDemo(() => new Date(NOW)), now: () => NOW }
}

describe('daily sync job', () => {
  it('syncs every connected account and reports what changed, run after run', async () => {
    const d = deps()
    const first = await runSyncJob(d)
    expect(first.ok).toBe(true)
    expect(first.items.map(i => i.name).sort()).toEqual(['Demo Bank', 'Demo Card'])
    expect(first.items.every(i => i.added > 20 && i.after === i.added && i.status === 'ok')).toBe(true)

    const second = await runSyncJob(d)
    expect(second.items.every(i => i.added === 1 && i.removed === 0)).toBe(true)        // a new pending transaction appears
    const third = await runSyncJob(d)
    expect(third.items.every(i => i.added === 2 && i.removed === 1)).toBe(true)         // pending one posts (replaced) + a new pending
    expect(third.items.every(i => i.after === second.items.find(s => s.name === i.name)!.after + 1)).toBe(true)
  })

  it('formats a readable summary', async () => {
    const d = deps()
    await runSyncJob(d)
    const text = formatReport(await runSyncJob(d))
    expect(text).toContain('OK')
    expect(text).toContain('Demo Bank: +1 new')
    expect(text).toContain('✓')
  })

  it('flags connections that need attention instead of failing silently', async () => {
    const store = createStore(null)
    store.data.items.p = { ...demoItem('p', 'bank'), provider: 'plaid', institution: { name: 'Some Bank', id: null }, demo: undefined }
    const r = await runSyncJob({ store, plaid: null, demo: createDemo(), now: () => NOW })   // plaid not configured
    expect(r.ok).toBe(false)
    expect(r.needsAttention[0]).toContain('Some Bank')
    expect(formatReport(r)).toContain('NEEDS ATTENTION')
  })

  it('handles having no accounts', async () => {
    const r = await runSyncJob({ store: createStore(null), plaid: null, demo: createDemo() })
    expect(r.ok).toBe(true)
    expect(formatReport(r)).toContain('No connected accounts')
  })

  it('persists the synced data (survives a restart)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'spendlens-job-'))
    const store = createStore(dir)
    store.data.items.a = demoItem('a', 'bank')
    await runSyncJob({ store, plaid: null, demo: createDemo(() => new Date(NOW)) })
    expect(Object.keys(createStore(dir).data.items.a.txns).length).toBeGreaterThan(20)
  })
})

describe('scheduler pieces', () => {
  it('builds a valid launchd agent for the chosen time with safely escaped paths', () => {
    const p = buildPlist({ node: '/opt/node & co/bin/node', script: '/p/server/job.ts', cwd: '/p', hour: 6, minute: 30, logFile: '/p/l.log' })
    expect(p).toContain(`<string>${LABEL}</string>`)
    expect(p).toContain('<key>Hour</key><integer>6</integer>')
    expect(p).toContain('<key>Minute</key><integer>30</integer>')
    expect(p).toContain('/opt/node &amp; co/bin/node')
    expect(p).not.toContain('node & co')
    expect(plistPath('/Users/x')).toBe(`/Users/x/Library/LaunchAgents/${LABEL}.plist`)
  })
  it('parses and validates times', () => {
    expect(parseTime('06:30')).toEqual({ hour: 6, minute: 30 })
    expect(parseTime('7:05')).toEqual({ hour: 7, minute: 5 })
    for (const bad of ['24:00', '12:60', 'noon', '6', '']) expect(parseTime(bad)).toBeNull()
  })
  it('lock stops overlapping runs but recovers from stale ones', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'spendlens-lock-')), 'l')
    expect(acquireLock(f, process.pid, 1000)).toBe(true)
    expect(acquireLock(f, process.pid, 2000)).toBe(false)                       // live and recent
    expect(acquireLock(f, process.pid, 1000 + 20 * 60 * 1000)).toBe(true)       // too old: stale
    releaseLock(f); expect(existsSync(f)).toBe(false)
    writeFileSync(f, JSON.stringify({ pid: 999999, at: 1000 }))                  // owner is gone
    expect(acquireLock(f, process.pid, 2000)).toBe(true)
    writeFileSync(f, 'garbage'); expect(acquireLock(f)).toBe(true)
    releaseLock(f)
  })
  it('keeps a bounded run log', async () => {
    const f = join(mkdtempSync(join(tmpdir(), 'spendlens-log-')), 'sync.log')
    const r = await runSyncJob({ store: createStore(null), plaid: null, demo: createDemo() })
    for (let i = 0; i < 5; i++) appendLog(f, r)
    expect(readLog(f, 3)).toHaveLength(3)
    for (let i = 0; i < 400; i++) appendLog(f, r, 1000)                         // force rotation
    expect(readFileSync(f, 'utf8').trim().split('\n').length).toBeLessThanOrEqual(201)
  })
})
