import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { autoSignin, codeFrom, nextStep } from '../auto-signin.ts'
import type { PlaidProvider } from '../plaid.ts'
import { AUTO_GRACE, createSigninWatch } from '../signin-watch.ts'
import { createStore, type Item } from '../store.ts'

describe('reading the sign-in window', () => {
  const choice = (checked: boolean) => `uid=g1:5 radio "Text me *******00000"\nuid=g1:6 "Text me"\nuid=g1:8 radio "Email me k***@gmail.com"${checked ? ' checked focusable' : ''}\nuid=g1:9 "Email me"\nuid=g1:12 button "Continue"${checked ? '' : ' disableable disabled'}`
  it('walks consent, email choice and code, and never picks text message', () => {
    expect(nextStep('uid=g1:9 heading "SpendLens uses Plaid to connect your account"\nuid=g1:19 button "Continue"')).toEqual({ do: 'click', ref: 'g1:19', as: 'consent' })
    expect(nextStep('uid=g1:9 heading "SpendLens uses Plaid to connect your account"\nuid=g1:19 button "Continue Loading" disableable disabled')).toEqual({ do: 'wait' })
    expect(nextStep(choice(false))).toEqual({ do: 'click', ref: 'g1:9', as: 'pick-email' })
    expect(nextStep(choice(true))).toEqual({ do: 'click', ref: 'g1:12', as: 'send-code' })
    expect(nextStep('uid=g1:5 radio "Text me *******00000"\nuid=g1:12 button "Continue" disabled').do).toBe('stop')
    expect(nextStep('uid=g1:5 "Code"\nuid=g1:6 textbox "Code"')).toEqual({ do: 'enter-code', label: 'g1:5' })
    expect(nextStep('uid=g1:5 "Code"\nuid=g1:6 textbox "Code" readonly value="000000"')).toEqual({ do: 'wait' })
  })
  it('stops when asked for a password, and does not press Continue on a screen it does not know', () => {
    expect(nextStep('uid=g1:5 textbox "User ID"\nuid=g1:6 textbox "Password"\nuid=g1:7 button "Continue"').do).toBe('stop')
    expect(nextStep('uid=g1:5 heading "Open a new account"\nuid=g1:7 button "Continue"')).toEqual({ do: 'wait' })
  })
})

describe('the emailed code', () => {
  const mail = { from: 'AmericanExpress@welcome.americanexpress.com', date: 100_000, auth: ' mx.google.com; dkim=pass header.i=@welcome.americanexpress.com header.s=1', text: 'Account Ending : 00001\nHere is your Re-authentication key for American Express Online Services.\n\n123456\n\nYou will have 10 minutes' }
  it('reads the key, not the account ending', () => expect(codeFrom(mail, 99_000)).toBe('123456'))
  it('refuses old, unsigned and look-alike emails', () => {
    expect(codeFrom(mail, 200_000)).toBeNull()
    expect(codeFrom({ ...mail, auth: ' mx.google.com; dkim=fail header.i=@welcome.americanexpress.com' }, 99_000)).toBeNull()
    expect(codeFrom({ ...mail, auth: ' evil.example; dkim=pass header.i=@welcome.americanexpress.com' }, 99_000)).toBeNull()
    expect(codeFrom({ ...mail, from: 'x@welcome.americanexpress.com.evil.example' }, 99_000)).toBeNull()
  })
})

describe('once a day', () => {
  function setup(code: string | null, signIn: () => Promise<void> = async () => {}, env: Record<string, string> = {}) {
    const store = createStore(null)
    store.data.items.a = { id: 'a', provider: 'plaid', accessToken: 'tok', institution: { name: 'American Express (Canada)', id: null }, accounts: [], cursor: null, txns: {}, createdAt: 1, lastSync: 1, status: 'ok', error: null } as Item
    const s = { code, runs: 0, t: Date.parse('2026-06-15T12:00:00') }
    const plaid = { itemError: async () => s.code, linkToken: async () => 'link' } as unknown as PlaidProvider
    const file = join(mkdtempSync(join(tmpdir(), 'sl-')), 'a.json')
    const go = (force = false) => autoSignin({ store, plaid, file, force, settleMs: 0, now: () => s.t, env: { AMEX_AUTO_SIGNIN: 'true', SMTP_HOST: 'h', SMTP_USER: 'u', SMTP_PASS: 'p', ...env }, signIn: async () => { s.runs++; expect(existsSync(file)).toBe(true); await signIn() } })
    return { s, go, store, plaid }
  }
  it('does nothing when off or when the connection is healthy', async () => {
    const off = setup('ITEM_LOGIN_REQUIRED', undefined, { AMEX_AUTO_SIGNIN: '' })
    expect((await off.go()).state).toBe('off')
    const fine = setup(null)
    expect((await fine.go()).state).toBe('not-needed')
    expect(off.s.runs + fine.s.runs).toBe(0)
  })
  it('signs in, and reports it only once Plaid agrees', async () => {
    const x = setup('ITEM_LOGIN_REQUIRED', async () => { x.s.code = null })
    expect((await x.go()).state).toBe('signed-in')
    expect((await setup('ITEM_LOGIN_REQUIRED').go()).state).toBe('failed')
  })
  it('starts the logout clock again, so a daily logout that is fixed daily never sends an email', async () => {
    const x = setup('ITEM_LOGIN_REQUIRED', async () => { x.s.code = null })
    const sent: string[] = []
    const w = createSigninWatch({ store: x.store, plaid: x.plaid, auto: () => true, now: () => x.s.t, send: async s => { sent.push(s); return true } })
    await w.check()
    x.s.t += 20 * 3600e3; expect((await x.go()).state).toBe('signed-in')
    x.s.code = 'ITEM_LOGIN_REQUIRED'; await w.check()          // logged out again before any check saw it healthy
    x.s.t += 20 * 3600e3; await w.check()
    expect(sent).toHaveLength(0)
    x.s.t += AUTO_GRACE; await w.check()
    expect(sent).toHaveLength(1)
  })
  it('tries once a day even after a failure, then again the next day', async () => {
    const x = setup('ITEM_LOGIN_REQUIRED', async () => { throw new Error('No code.') })
    expect(await x.go()).toMatchObject({ state: 'failed', why: 'No code.' })
    expect((await x.go()).state).toBe('already-tried')
    x.s.t += 24 * 3600e3
    expect((await x.go()).state).toBe('failed')
    expect(x.s.runs).toBe(2)
  })
})
