import type { Store } from './store.ts'
import type { PlaidProvider } from './plaid.ts'

const HOUR = 3600e3
export const CHECK_EVERY = 2 * HOUR
export const REMIND_EVERY = 72 * HOUR
/** A bank SpendLens signs in to by itself: the daily job reports a failure, so this only speaks up if that never happened. */
export const AUTO_GRACE = 26 * HOUR

export interface SigninWatchDeps {
  store: Store
  plaid: PlaidProvider | null
  /** Sends one plain-text email; resolves true when it went out. */
  send: (subject: string, text: string) => Promise<boolean>
  /** The app's private address (Tailscale, tailnet only). The email links to it; without it the email has no link. */
  appUrl?: string
  /** True for a bank the daily job signs in to by itself (see auto-signin.ts). */
  auto?: (bank: string) => boolean
  now?: () => number
}

/**
 * Watches Plaid connections for "sign in again" and emails a one-tap link the moment one appears.
 * It does not sign in itself: the link opens SpendLens (behind its own lock), and you finish the bank's sign-in and code yourself.
 * Uses /item/get, which only reads the connection's status: it does not contact the bank, so it cannot trigger a code.
 */
export function createSigninWatch({ store, plaid, send, appUrl, auto = () => false, now = Date.now }: SigninWatchDeps) {
  let running = false

  async function check() {
    if (!plaid || running) return
    running = true
    try {
      // 1. ask Plaid about every connection (network: the store may be reloaded meanwhile, so no changes yet)
      const codes = new Map<string, string | null>()
      for (const item of Object.values(store.data.items)) {
        if (item.provider !== 'plaid' || !item.accessToken) continue
        try { codes.set(item.id, await plaid.itemError(item)) } catch { /* network or Plaid outage: try again next round */ }
      }
      // 2. apply to the freshest copy of the store in one synchronous step, and pick who gets an email
      const due: { id: string; bank: string; reminder: boolean }[] = []
      let changed = false
      const items = store.data.items
      for (const [id, code] of codes) {
        const item = items[id]
        if (!item) continue
        if (code === 'ITEM_LOGIN_REQUIRED' && item.status !== 'login_required') {
          item.status = 'login_required'; item.error = 'Your bank needs you to sign in again.'; changed = true
        }
        if (item.status !== 'login_required') {
          if (item.signinAlertAt || item.signinNeededAt) { delete item.signinAlertAt; delete item.signinNeededAt; changed = true }   // fixed: the next logout alerts straight away
          continue
        }
        if (!item.signinNeededAt) { item.signinNeededAt = now(); changed = true }
        if (auto(item.institution.name) && now() - item.signinNeededAt < AUTO_GRACE) continue
        if (!item.signinAlertAt || now() - item.signinAlertAt >= REMIND_EVERY) due.push({ id, bank: item.institution.name, reminder: !!item.signinAlertAt })
      }
      if (changed) store.save()
      // 3. send, then record each sent email the same way
      for (const d of due) {
        const { subject, text } = signinEmail(d.bank, d.id, appUrl, d.reminder)
        if (!(await send(subject, text))) continue
        const item = store.data.items[d.id]
        if (item) { item.signinAlertAt = now(); store.save() }
      }
    } finally { running = false }
  }

  let timer: ReturnType<typeof setInterval> | null = null
  return {
    check,
    start() { if (timer || !plaid) return; setTimeout(() => void check(), 60e3); timer = setInterval(() => void check(), CHECK_EVERY) },
    stop() { if (timer) clearInterval(timer); timer = null },
  }
}

/** Plain text only: the bank's name and a link to your own app. No amounts, balances or account numbers. */
export function signinEmail(bank: string, itemId: string, appUrl: string | undefined, reminder: boolean, autoFailed?: string) {
  const link = appUrl ? `${appUrl.replace(/\/+$/, '')}/#signin=${encodeURIComponent(itemId)}` : null
  return {
    subject: `${reminder ? 'Reminder: ' : ''}Sign in to ${bank} again in SpendLens`,
    text: [
      `${bank} stopped sharing new transactions with SpendLens until you sign in again.`,
      ...(autoFailed ? [`The automatic sign-in did not work: ${autoFailed} It tries again tomorrow.`] : []),
      '',
      link ? `Open this link on your phone or Mac. After Face ID, SpendLens shows ${bank} with Reconnect ready: tap it, sign in and enter the code it sends you:\n${link}`
        : 'Open SpendLens and tap "sign in again" at the top of the page.',
      '',
      'SpendLens does not store your bank password.',
      `If it is still not fixed, you will get one reminder every ${REMIND_EVERY / HOUR / 24} days.`,
    ].join('\n'),
  }
}
