import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import type { PlaidProvider } from './plaid.ts'
import type { Store } from './store.ts'

/*
 * Optional (AMEX_AUTO_SIGNIN=true): American Express asks for a new one-time code about once a day. Before the daily sync,
 * this opens Plaid's own reconnect window in a separate Chrome profile, picks "Email me", reads the code from the mailbox it
 * is forwarded to, and enters it. Plaid already holds the login, so no bank password is stored or typed here.
 * It tries once a day at most and stops on any screen it does not recognise.
 */
export const AMEX = /american express/i
const SENDER = 'welcome.americanexpress.com'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/* ---- reading the window (chrome-devtools-axi text snapshots) ---- */
export type Step =
  | { do: 'click'; ref: string; as: 'consent' | 'pick-email' | 'send-code' }
  | { do: 'enter-code'; label: string }
  | { do: 'wait' }
  | { do: 'stop'; why: string }

const find = (snap: string, re: RegExp) => {
  const line = snap.split('\n').find(l => re.test(l) && !/\bdisabled\b/.test(l))
  return line?.match(/uid=(\S+)/)?.[1]
}

export function nextStep(snap: string): Step {
  if (/textbox "[^"]*(password|user ?(id|name))/i.test(snap)) return { do: 'stop', why: 'Amex is asking for your user ID and password again.' }
  if (/textbox "Code"/.test(snap)) {
    const label = find(snap, /uid=\S+ "Code"/)
    return /textbox "Code".*readonly/.test(snap) || !label ? { do: 'wait' } : { do: 'enter-code', label }
  }
  const go = find(snap, /button "Continue"/)
  if (/radio "/.test(snap)) {
    if (/radio "Email me[^\n]*\bchecked\b/.test(snap)) return go ? { do: 'click', ref: go, as: 'send-code' } : { do: 'wait' }
    const email = find(snap, /uid=\S+ "Email me"/)
    return email ? { do: 'click', ref: email, as: 'pick-email' } : { do: 'stop', why: 'Amex did not offer to email the code.' }
  }
  if (go && /uses Plaid to connect your account/.test(snap)) return { do: 'click', ref: go, as: 'consent' }
  return { do: 'wait' }
}

/* ---- the emailed code ---- */
export interface CodeMail { from: string; date: number; auth: string; text: string }

/** The code, only from a genuine Amex email (Gmail verified its signature) sent after we asked for one. */
export function codeFrom(m: CodeMail, askedAt: number): string | null {
  if (!m.from.toLowerCase().endsWith(`@${SENDER}`) || m.date < askedAt - 5000) return null
  if (!/^\s*mx\.google\.com;/.test(m.auth) || !m.auth.includes(`dkim=pass header.i=@${SENDER}`)) return null
  return m.text.replace(/\s+/g, ' ').match(/Re-authentication key for American Express Online Services\.\s*(\d{6})\b/i)?.[1] ?? null
}

export async function waitForCode(env: Record<string, string>, askedAt: number, timeoutMs = 120e3): Promise<string | null> {
  const imap = new ImapFlow({
    host: env.SMTP_HOST.replace(/^smtp\./, 'imap.'), port: 993, secure: true, logger: false,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS.replace(/\s/g, '') },
  })
  imap.on('error', () => { /* the pending call rejects too */ })
  await imap.connect()
  try {
    await imap.mailboxOpen('INBOX', { readOnly: true })
    for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(3000)) {
      await imap.noop()
      const ids = await imap.search({ from: SENDER, since: new Date(askedAt - 86400e3) }, { uid: true }) || []
      for (const uid of ids.slice(-3).reverse()) {
        const raw = await imap.fetchOne(String(uid), { source: true }, { uid: true })
        if (!raw || !raw.source) continue
        const p = await simpleParser(raw.source)
        const auth = p.headerLines.find(h => h.key === 'authentication-results')?.line.replace(/^[^:]+:/, '').replace(/\s+/g, ' ') ?? ''
        const code = codeFrom({ from: p.from?.value[0]?.address ?? '', date: p.date?.getTime() ?? 0, auth, text: p.text ?? '' }, askedAt)
        if (code) return code
      }
    }
    return null
  } finally { await imap.logout().catch(() => {}) }
}

class BrowserError extends Error {}

/* ---- the browser: its own Chrome profile, closed afterwards ---- */
function browser() {
  const home = join(homedir(), '.spendlens-browser')
  mkdirSync(join(home, 'profile'), { recursive: true, mode: 0o700 })
  const mcp = join(home, 'mcp', 'node_modules', 'chrome-devtools-mcp', 'out', 'Default', 'gen', 'src', 'bin', 'chrome-devtools-mcp.js')
  const env = {
    ...process.env, PATH: `${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    CHROME_DEVTOOLS_AXI_SESSION: 'spendlens', CHROME_DEVTOOLS_AXI_USER_DATA_DIR: join(home, 'profile'), CHROME_DEVTOOLS_AXI_HEADED: '1',
    CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1', CHROME_DEVTOOLS_AXI_BRIDGE_TIMEOUT_MS: '90000',
    ...(existsSync(mcp) ? { CHROME_DEVTOOLS_AXI_MCP_PATH: mcp } : {}),   // a pinned copy, so a new release cannot break the morning run
  }
  return async (...args: string[]) => {
    try { return (await promisify(execFile)('chrome-devtools-axi', args, { env, timeout: 100e3, maxBuffer: 8e6 })).stdout }
    catch (e) {
      const { stdout = '', stderr = '' } = e as { stdout?: string; stderr?: string }
      // never logged for key presses: those are the code
      if (args[0] !== 'press') console.log(`  browser: ${args[0]} failed: ${(stdout + stderr).replace(/https?:\S+/g, '<url>').replace(/\s+/g, ' ').slice(0, 200)}`)
      throw new BrowserError(`The browser stopped responding (${args[0]}).`)
    }
  }
}

const page = (token: string) => `<!doctype html><meta charset="utf-8"><title>SpendLens reconnect</title><body><p>Reconnecting American Express</p>
<script src="https://cdn.plaid.com/link/v2/stable/link-initialize.js"></script>
<script>window.result='open';Plaid.create({token:${JSON.stringify(token)},onSuccess:()=>{result='signed-in'},onExit:()=>{result='closed'}}).open()</script>`

export async function signIn(token: string, env: Record<string, string>, html = page(token), getCode = waitForCode) {
  const path = `/${randomBytes(16).toString('hex')}`
  const srv = createServer((q, r) => { const ok = q.url === path; r.writeHead(ok ? 200 : 404, { 'content-type': 'text/html', 'cache-control': 'no-store' }); r.end(ok ? html : '') })
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r))
  const ax = browser()
  let askedAt = 0, entered = false, last = Date.now(), misses = 0
  const done = new Set<string>()
  try {
    await ax('open', 'about:blank').catch(() => {})   // the first open in a new Chrome can load the page without selecting its tab
    await ax('open', `http://127.0.0.1:${(srv.address() as AddressInfo).port}${path}`)
    for (const end = Date.now() + 5 * 60e3; Date.now() < end; await sleep(1000)) {
      let result = '', step: Step
      try {
        result = await ax('eval', 'window.result')
        step = nextStep(await ax('snapshot'))
        if (step.do === 'click' && !(step.as === 'send-code' && done.has('send-code'))) {   // never ask for a second code
          if (step.as !== 'pick-email') askedAt = Date.now()
          await ax('click', `@${step.ref}`)
          done.add(step.as)
        }
        misses = 0
      } catch (e) {
        // the page redraws between reading it and clicking: look again, and only click what is still there
        if (!(e instanceof BrowserError) || ++misses >= 5) throw e
        await sleep(4000)
        continue
      }
      if (result.includes('signed-in')) return
      if (result.includes('closed')) throw new Error('The sign-in window closed before it finished.')
      if (step.do === 'stop') throw new Error(step.why)
      if (step.do === 'wait') { if (Date.now() - last > 75e3) throw new Error('The sign-in window showed a screen SpendLens does not know.'); continue }
      last = Date.now()
      if (step.do === 'click') continue
      if (entered) throw new Error('Amex did not accept the code.')
      const code = await getCode(env, askedAt)
      if (!code) throw new Error('No Amex code email arrived. Check the Gmail filter that forwards it.')
      const label = nextStep(await ax('snapshot'))
      if (label.do !== 'enter-code') throw new Error('The code box went away.')
      await ax('click', `@${label.label}`)
      for (const d of code) await ax('press', d)       // Plaid's box ignores a pasted value
      const submit = find(await ax('snapshot'), /button "Submit"/)
      if (!submit) throw new Error('The code could not be entered.')
      entered = true
      await ax('click', `@${submit}`)
      await sleep(2000)
      last = Date.now()
    }
    throw new Error('The sign-in took too long.')
  } finally {
    srv.close(); srv.closeAllConnections()
    await ax('stop').catch(() => {})
  }
}

/* ---- once a day ---- */
export interface AutoSigninDeps {
  store: Store; plaid: PlaidProvider | null; env: Record<string, string>
  /** Remembers the last day it tried. */
  file: string
  force?: boolean
  /** Someone tapped Reconnect: the once-a-day limit does not apply, and the tap does not use it up. */
  manual?: boolean
  now?: () => number
  signIn?: (token: string, env: Record<string, string>) => Promise<void>
  settleMs?: number
}
export type AutoSigninResult = { state: 'off' | 'not-needed' | 'already-tried' | 'signed-in' } | { state: 'failed'; bank: string; itemId: string; why: string }

/** Signs in to Amex if, and only if, it is switched on, Plaid says a new sign-in is needed, and it has not tried today. */
export async function autoSignin({ store, plaid, env, file, force, manual, now = Date.now, signIn: run = signIn, settleMs = 5000 }: AutoSigninDeps): Promise<AutoSigninResult> {
  const item = Object.values(store.data.items).find(i => i.provider === 'plaid' && i.accessToken && AMEX.test(i.institution.name))
  if (env.AMEX_AUTO_SIGNIN !== 'true' || !plaid || !item) return { state: 'off' }
  const failed = (why: string): AutoSigninResult => ({ state: 'failed', bank: item.institution.name, itemId: item.id, why })
  try {
    if (!force && await plaid.itemError(item) !== 'ITEM_LOGIN_REQUIRED') return { state: 'not-needed' }
    const today = new Date(now()).toLocaleDateString('en-CA')
    let tried = ''
    try { tried = JSON.parse(readFileSync(file, 'utf8')).day } catch { /* never tried */ }
    if (!force && !manual && tried === today) return { state: 'already-tried' }
    if (!force && !manual) writeFileSync(file, JSON.stringify({ day: today }))      // before trying, so a crash cannot cause repeated attempts
    if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASS) return failed('The mailbox for the codes is not set up (SMTP_HOST, SMTP_USER, SMTP_PASS).')
    await run(await plaid.linkToken(item.accessToken), env)
    let code = await plaid.itemError(item)
    for (let i = 0; code && i < 6; i++) { await sleep(settleMs); code = await plaid.itemError(item) }   // Plaid's status can lag a little
    if (code) return failed(`Plaid still reports ${code}.`)
    const fresh = store.data.items[item.id]      // minutes have passed: change the newest copy
    if (fresh) { delete fresh.signinNeededAt; delete fresh.signinAlertAt; store.save() }   // the next logout is a new one
    return { state: 'signed-in' }
  } catch (e) {
    return failed((e as Error).message)
  }
}
