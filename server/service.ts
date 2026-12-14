import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadEnv } from './env.ts'
import { buildServicePlist, SERVICE_LABEL, servicePlistPath } from './schedule.ts'

/**
 *  node server/service.ts --install [--keep-awake] [--dry-run]   run SpendLens in the background (start at login, restart if it stops)
 *  node server/service.ts --uninstall
 *  node server/service.ts --status                              is it running, and how to reach it from your other devices
 */
const root = join(import.meta.dirname, '..')
const dataDir = join(root, 'server', 'data')
const args = process.argv.slice(2)
const flag = (n: string) => args.includes(n)
const uid = process.getuid?.() ?? 501
const target = `gui/${uid}/${SERVICE_LABEL}`
const run = (cmd: string, a: string[]) => execFileSync(cmd, a, { stdio: 'pipe' }).toString()
const loaded = () => { try { run('launchctl', ['print', target]); return true } catch { return false } }
const port = Number(loadEnv(root).PORT) || 4173
const tailscale = () => { for (const c of ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']) { try { return { cmd: c, out: run(c, ['status']) } } catch (e) { if ((e as { stdout?: Buffer }).stdout?.length) return { cmd: c, out: (e as { stdout: Buffer }).stdout.toString() } } } return null }

function install() {
  if (process.platform !== 'darwin') { console.log(`Automatic setup is for macOS. On Linux run: cd ${root} && npm run start (under systemd or pm2).`); return 0 }
  if (!existsSync(join(root, 'dist', 'index.html')) || !flag('--dry-run')) { console.log('Building the app...'); execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' }) }
  const plist = buildServicePlist({ node: process.execPath, script: join(root, 'server', 'start.ts'), cwd: root, logFile: join(dataDir, 'server.log'), keepAwake: flag('--keep-awake') })
  if (flag('--dry-run')) {
    const tmp = join(mkdtempSync(join(tmpdir(), 'spendlens-')), 'x.plist'); writeFileSync(tmp, plist)
    console.log(plist); console.log(`plutil: ${run('plutil', ['-lint', tmp]).trim()} (dry run, nothing installed)`); unlinkSync(tmp); return 0
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  writeFileSync(servicePlistPath(), plist)
  if (loaded()) { try { run('launchctl', ['bootout', target]) } catch { /* ignore */ } }
  run('launchctl', ['bootstrap', `gui/${uid}`, servicePlistPath()])
  console.log(`SpendLens now runs in the background at http://localhost:${port}${flag('--keep-awake') ? ' (and keeps this Mac awake)' : ''}.\n  It starts at login and restarts if it stops. Log: ${join(dataDir, 'server.log')}\nNext: npm run remote:status`)
  return 0
}

function uninstall() {
  if (loaded()) { try { run('launchctl', ['bootout', target]) } catch { /* ignore */ } }
  if (existsSync(servicePlistPath())) unlinkSync(servicePlistPath())
  console.log('Background service removed.')
  return 0
}

async function status() {
  const on = process.platform === 'darwin' && loaded()
  let reachable = false
  try { reachable = (await fetch(`http://127.0.0.1:${port}/api/bank/status`)).ok } catch { /* not running */ }
  console.log(`Background service: ${on ? 'loaded' : 'not installed (npm run service:install)'}`)
  console.log(`App on this Mac:    ${reachable ? `running at http://localhost:${port}` : 'not reachable'}`)
  const ts = tailscale()
  if (!ts) { console.log('Tailscale:          not installed. Get it at https://tailscale.com/download, sign in, then run: npm run remote:status'); return 0 }
  const logged = !/logged out|NeedsLogin|stopped/i.test(ts.out)
  console.log(`Tailscale:          ${logged ? 'connected' : 'installed but not signed in (open the Tailscale app and sign in)'}`)
  if (logged) {
    try {
      const serve = run(ts.cmd, ['serve', 'status'])
      console.log(serve.includes(String(port)) ? `Remote access:      ON\n${serve.trim()}` : `Remote access:      OFF. Turn it on with: ${ts.cmd === 'tailscale' ? 'tailscale' : ts.cmd} serve --bg ${port}`)
    } catch { console.log(`Remote access:      OFF. Turn it on with: tailscale serve --bg ${port}`) }
  }
  return 0
}

const code = flag('--install') ? install() : flag('--uninstall') ? uninstall() : await status()
process.exit(code)
