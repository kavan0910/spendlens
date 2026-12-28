import { describe, expect, it } from 'vitest'
import { createStore, type Item } from '../store.ts'
import type { PlaidProvider } from '../plaid.ts'
import { AUTO_GRACE, createSigninWatch, REMIND_EVERY, signinEmail } from '../signin-watch.ts'

const item = (id: string, name: string, status: Item['status'] = 'ok'): Item => ({
  id, provider: 'plaid', accessToken: `access-secret-${id}`, institution: { name, id: null }, accounts: [], cursor: null, txns: {},
  createdAt: 1, lastSync: 1, status, error: null,
})

function setup(codes: Record<string, string | null>, sendOk = true, auto?: (bank: string) => boolean) {
  const store = createStore(null)
  store.data.items.amex = item('amex', 'American Express (Canada)')
  store.data.items.eq = item('eq', 'EQ Bank')
  let t = 1_000_000
  const sent: { subject: string; text: string }[] = []
  const plaid = { itemError: async (i: { accessToken?: string }) => codes[i.accessToken!.replace('access-secret-', '')] ?? null } as unknown as PlaidProvider
  const w = createSigninWatch({ store, plaid, auto, appUrl: 'https://box.example.ts.net/', now: () => t, send: async (subject, text) => { if (sendOk) sent.push({ subject, text }); return sendOk } })
  return { store, w, sent, codes, tick: (ms: number) => { t += ms } }
}

describe('sign-in watch', () => {
  it('emails once when a bank logs out, then only a reminder every 3 days', async () => {
    const s = setup({ amex: 'ITEM_LOGIN_REQUIRED' })
    await s.w.check()
    expect(s.store.data.items.amex.status).toBe('login_required')
    expect(s.store.data.items.eq.status).toBe('ok')
    expect(s.sent).toHaveLength(1)
    expect(s.sent[0].subject).toBe('Sign in to American Express (Canada) again in SpendLens')
    expect(s.sent[0].text).toContain('https://box.example.ts.net/#signin=amex')

    s.tick(2 * 3600e3); await s.w.check()
    expect(s.sent).toHaveLength(1)                     // no repeat every 2 hours

    s.tick(REMIND_EVERY); await s.w.check()
    expect(s.sent).toHaveLength(2)
    expect(s.sent[1].subject).toMatch(/^Reminder: /)
  })

  it('resets once you sign in, so the next logout alerts straight away', async () => {
    const s = setup({ amex: 'ITEM_LOGIN_REQUIRED' })
    await s.w.check()
    s.codes.amex = null; s.store.data.items.amex.status = 'ok'   // you reconnected and the sync worked
    await s.w.check()
    expect(s.store.data.items.amex.signinAlertAt).toBeUndefined()
    s.codes.amex = 'ITEM_LOGIN_REQUIRED'; s.tick(3600e3)
    await s.w.check()
    expect(s.sent).toHaveLength(2)
  })

  it('stays quiet about a bank the daily job signs in to, unless the logout outlasts it', async () => {
    const s = setup({ amex: 'ITEM_LOGIN_REQUIRED' }, true, bank => /american express/i.test(bank))
    await s.w.check(); s.tick(20 * 3600e3); await s.w.check()
    expect(s.sent).toHaveLength(0)
    s.tick(AUTO_GRACE); await s.w.check()
    expect(s.sent).toHaveLength(1)
  })

  it('tries again next round when the email fails', async () => {
    const s = setup({ amex: 'ITEM_LOGIN_REQUIRED' }, false)
    await s.w.check()
    expect(s.store.data.items.amex.signinAlertAt).toBeUndefined()
  })

  it('never puts tokens, amounts or account details in the email', () => {
    const { subject, text } = signinEmail('American Express (Canada)', 'amex', 'https://box.example.ts.net', false)
    expect(subject + text).not.toMatch(/access-|secret|\$|balance/i)
    expect(text).toContain('does not store your bank password')
    expect(signinEmail('X', 'a', undefined, false).text).not.toContain('http')
  })
})
