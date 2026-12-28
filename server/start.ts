import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { loadEnv } from './env.ts'
import { checkAccess, SECURITY_HEADERS } from './access.ts'
import { buildBankDeps, buildCouch, buildLock, buildMarkets, buildTrading } from './index.ts'
import { createBankApi } from './api.ts'
import { createMailer } from './markets/mailer.ts'
import { AMEX, autoSignin } from './auto-signin.ts'
import { createReconnector } from './reconnect.ts'
import { acquireLock, releaseLock } from './schedule.ts'
import { createSigninWatch } from './signin-watch.ts'

/** Serves the built app (dist/) and the bank API from one process. Binds to localhost only. */
const env = loadEnv()
const root = process.cwd()
const dist = join(root, 'dist')
const bankDeps = buildBankDeps(env, root)
const syncLock = join(root, 'server', 'data', 'sync.lock')
// tapping Reconnect on Amex in the app signs in here, on the Mac
const reconnect = createReconnector({
  itemId: () => env.AMEX_AUTO_SIGNIN === 'true' && bankDeps.plaid ? Object.values(bankDeps.store.data.items).find(i => i.provider === 'plaid' && AMEX.test(i.institution.name))?.id ?? null : null,
  signin: async () => {
    const r = await autoSignin({ store: bankDeps.store, plaid: bankDeps.plaid, env, file: join(root, 'server', 'data', 'auto-signin.json'), manual: true })
    console.log(`Amex reconnect from the app: ${r.state}${r.state === 'failed' ? ` (${r.why})` : ''}`)
    return r
  },
  acquire: () => acquireLock(syncLock), release: () => releaseLock(syncLock),
})
const api = createBankApi({ ...bankDeps, reconnect })
const markets = buildMarkets(env, root)
const trading = buildTrading(env, root)
const couch = buildCouch(env, root)
const lock = buildLock(root)
markets.scanner.start()   // background signal scan + email alerts
// emails a one-tap link when a bank asks you to sign in again
const mailer = createMailer(env)
const signinTo = (env.SIGNIN_EMAIL_TO || '').split(/[,;]/).map(x => x.trim()).filter(Boolean)   // bank sign-in links go only to addresses you name
createSigninWatch({ store: bankDeps.store, plaid: bankDeps.plaid, appUrl: env.SPENDLENS_URL || undefined, auto: bank => env.AMEX_AUTO_SIGNIN === 'true' && AMEX.test(bank), send: async (s, t) => signinTo.length > 0 && mailer.sendNotice(s, t, signinTo) }).start()
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.csv': 'text/csv', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json',
  '.webmanifest': 'application/manifest+json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
}

createServer((req, res) => {
  const verdict = checkAccess(req.headers, env)
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v)
  if (!verdict.ok) { res.statusCode = 403; res.setHeader('content-type', 'text/plain; charset=utf-8'); res.end(verdict.reason); return }
  if ((req.url ?? '').startsWith('/api/')) res.setHeader('cache-control', 'no-store')
  api(req, res, () => markets.handler(req, res, () => trading.handler(req, res, () => couch.handler(req, res, () => lock.handler(req, res, () => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0])
    let file = normalize(join(dist, path))
    if (!file.startsWith(dist)) { res.statusCode = 403; res.end(); return }
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html')   // SPA fallback
    res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream')
    if (path === '/sw.js' || file.endsWith('index.html')) res.setHeader('cache-control', 'no-cache')   // app updates reach the Home Screen app at once
    res.end(readFileSync(file))
  })))))
}).listen(Number(env.PORT) || 4173, '127.0.0.1', () => console.log(`SpendLens running at http://localhost:${Number(env.PORT) || 4173}`))
