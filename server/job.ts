import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { autoSignin } from './auto-signin.ts'
import { loadEnv } from './env.ts'
import { buildBankDeps } from './index.ts'
import { createMailer } from './markets/mailer.ts'
import { acquireLock, appendLog, buildPlist, LABEL, parseTime, plistPath, readLog, releaseLock } from './schedule.ts'
import { signinEmail } from './signin-watch.ts'
import { formatReport, runSyncJob } from './sync.ts'

/**
 *  node server/job.ts                       sync every connected account now (what the daily schedule runs)
 *  node server/job.ts --signin              the same, but sign in to Amex again first even if it is not needed (a test)
 *  node server/job.ts --install [--time HH:MM] [--dry-run]   schedule it daily (macOS launchd), default 06:30
 *  node server/job.ts --uninstall           remove the schedule
 *  node server/job.ts --status              is it scheduled, and what did the last runs do
 */
const root = join(import.meta.dirname, '..')
const dataDir = join(root, 'server', 'data')
const logFile = join(dataDir, 'sync.log')
const args = process.argv.slice(2)
const flag = (n: string) => args.includes(n)
const value = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const uid = process.getuid?.() ?? 501
const target = `gui/${uid}/${LABEL}`
const launchctl = (...a: string[]) => execFileSync('launchctl', a, { stdio: 'pipe' }).toString()
const loaded = () => { try { launchctl('print', target); return true } catch { return false } }

function notify(message: string) {
  if (process.platform !== 'darwin') return
  try { execFileSync('osascript', ['-e', `display notification ${JSON.stringify(message)} with title "SpendLens: bank sync needs attention"`], { stdio: 'ignore' }) } catch { /* best effort */ }
}

async function run() {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const lock = join(dataDir, 'sync.lock')
  if (!acquireLock(lock)) { console.log('Another sync is already running. Skipping.'); return 0 }
  try {
    const env = loadEnv(root)
    const deps = buildBankDeps(env, root)
    const signin = await autoSignin({ store: deps.store, plaid: deps.plaid, env, file: join(dataDir, 'auto-signin.json'), force: flag('--signin') })
    if (signin.state !== 'off') console.log(`Amex sign-in: ${signin.state}${signin.state === 'failed' ? ` (${signin.why})` : ''}`)
    if (signin.state === 'failed') {
      const to = (env.SIGNIN_EMAIL_TO || '').split(/[,;]/).map(x => x.trim()).filter(Boolean)
      const { subject, text } = signinEmail(signin.bank, signin.itemId, env.SPENDLENS_URL || undefined, false, signin.why)
      if (to.length) await createMailer(env).sendNotice(subject, text, to)
    }
    let report = await runSyncJob(deps)
    if (signin.state === 'signed-in') {        // Plaid fetches the newest rows in the background after a sign-in
      appendLog(logFile, report); console.log(formatReport(report))
      await new Promise(r => setTimeout(r, 60e3))
      report = await runSyncJob(deps)
    }
    appendLog(logFile, report)
    console.log(formatReport(report))
    if (!report.ok) notify(report.needsAttention.join(' · '))
    return report.ok ? 0 : 1
  } finally { releaseLock(lock) }
}

function install() {
  if (process.platform !== 'darwin') {
    console.log(`Scheduling is automated on macOS only. On Linux add this to \`crontab -e\`:\n30 6 * * * cd ${root} && ${process.execPath} server/job.ts >> server/data/sync.log 2>&1`)
    return 0
  }
  const t = parseTime(value('--time') ?? '06:30')
  if (!t) { console.error('Use --time HH:MM (24-hour), e.g. --time 07:15'); return 2 }
  const plist = buildPlist({ node: process.execPath, script: join(root, 'server', 'job.ts'), cwd: root, ...t, logFile: join(dataDir, 'launchd.log') })
  if (flag('--dry-run')) {
    const tmp = join(mkdtempSync(join(tmpdir(), 'spendlens-')), 'x.plist')
    writeFileSync(tmp, plist)
    console.log(plist)
    console.log(`plutil: ${execFileSync('plutil', ['-lint', tmp]).toString().trim()}  (dry run, nothing installed)`)
    unlinkSync(tmp)
    return 0
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  writeFileSync(plistPath(), plist)
  if (loaded()) { try { launchctl('bootout', target) } catch { /* ignore */ } }
  launchctl('bootstrap', `gui/${uid}`, plistPath())
  console.log(`Scheduled: syncs every day at ${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}.\n  agent: ${plistPath()}\n  log:   ${logFile}\n  If the Mac is asleep at that time, the sync runs when it wakes.\nRemove with: npm run sync:uninstall`)
  return 0
}

function uninstall() {
  if (loaded()) { try { launchctl('bootout', target) } catch { /* ignore */ } }
  if (existsSync(plistPath())) unlinkSync(plistPath())
  console.log('Daily sync removed.')
  return 0
}

function status() {
  const on = process.platform === 'darwin' && loaded()
  console.log(`Daily schedule: ${on ? 'ON' : existsSync(plistPath()) ? 'installed but not loaded' : 'not installed (npm run sync:install)'}`)
  const last = readLog(logFile, 3)
  if (!last.length) console.log('No runs recorded yet. Try: npm run sync')
  for (const r of last) console.log('\n' + formatReport(r))
  return 0
}

const code = flag('--install') ? install() : flag('--uninstall') ? uninstall() : flag('--status') ? status() : await run()
process.exit(code)
