import { appendFileSync, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { JobReport } from './sync.ts'

export const LABEL = 'com.spendlens.sync'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export interface PlistOpts { node: string; script: string; cwd: string; hour: number; minute: number; logFile: string }

/** A macOS launchd agent that runs the sync job every day. launchd also runs a missed job when the Mac wakes up. */
export function buildPlist(o: PlistOpts): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${esc(o.node)}</string>
    <string>${esc(o.script)}</string>
  </array>
  <key>WorkingDirectory</key><string>${esc(o.cwd)}</string>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>${o.hour}</integer><key>Minute</key><integer>${o.minute}</integer></dict>
  <key>StandardOutPath</key><string>${esc(o.logFile)}</string>
  <key>StandardErrorPath</key><string>${esc(o.logFile)}</string>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
`
}

export const plistPath = (home = homedir()) => join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`)

export const SERVICE_LABEL = 'com.spendlens.server'
export const servicePlistPath = (home = homedir()) => join(home, 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`)

/** Keeps the SpendLens server running: starts at login, restarts if it stops. keepAwake wraps it in caffeinate (-i idle, -s system sleep while on power) so the Mac stays reachable. */
export function buildServicePlist(o: { node: string; script: string; cwd: string; logFile: string; keepAwake?: boolean }): string {
  const args = (o.keepAwake ? ['/usr/bin/caffeinate', '-i', '-s', o.node, o.script] : [o.node, o.script]).map(a => `    <string>${esc(a)}</string>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>WorkingDirectory</key><string>${esc(o.cwd)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${esc(o.logFile)}</string>
  <key>StandardErrorPath</key><string>${esc(o.logFile)}</string>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`
}

export function parseTime(s: string): { hour: number; minute: number } | null {
  const m = s.match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return null
  const hour = +m[1], minute = +m[2]
  return hour < 24 && minute < 60 ? { hour, minute } : null
}

/* ---- run log (one JSON object per line), kept small ---- */
export function appendLog(file: string, report: JobReport, maxBytes = 512 * 1024) {
  appendFileSync(file, JSON.stringify(report) + '\n')
  if (existsSync(file) && statSync(file).size > maxBytes) {
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    writeFileSync(file, lines.slice(-200).join('\n') + '\n')
  }
}
export function readLog(file: string, n = 3): JobReport[] {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).slice(-n).flatMap(l => { try { return [JSON.parse(l) as JobReport] } catch { return [] } })
}

/* ---- lock: never run two syncs at once ---- */
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
export function acquireLock(file: string, pid = process.pid, now = Date.now(), maxAgeMs = 15 * 60 * 1000): boolean {
  if (existsSync(file)) {
    try {
      const l = JSON.parse(readFileSync(file, 'utf8')) as { pid: number; at: number }
      if (now - l.at < maxAgeMs && alive(l.pid)) return false     // a live, recent run owns it; otherwise it is stale
    } catch { /* corrupt lock: take it */ }
  }
  writeFileSync(file, JSON.stringify({ pid, at: now }))
  return true
}
export function releaseLock(file: string) { try { unlinkSync(file) } catch { /* already gone */ } }
