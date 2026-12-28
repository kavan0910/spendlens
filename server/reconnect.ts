import type { AutoSigninResult } from './auto-signin.ts'

/** What the app shows while the Mac signs in to a bank after someone taps Reconnect. */
export interface ReconnectState { itemId: string; state: 'idle' | 'running' | 'signed-in' | 'not-needed' | 'failed'; why: string | null }
export interface Reconnector { state(): ReconnectState | null; start(itemId: string): ReconnectState | null }

const DAY = 24 * 3600e3
/** A result is news for a while, then the button goes back to normal. */
const SHOW_FOR = 10 * 60e3
/** Repeated sign-ins can make a bank lock the account. */
export const MAX_TAPS = 3

export interface ReconnectorDeps {
  /** The connection the Mac can sign in to by itself, if any. */
  itemId: () => string | null
  signin: () => Promise<AutoSigninResult>
  /** Shared with the daily job, so the two never sign in at the same time. */
  acquire: () => boolean
  release: () => void
  now?: () => number
}

export function createReconnector({ itemId, signin, acquire, release, now = Date.now }: ReconnectorDeps): Reconnector {
  let cur: ReconnectState | null = null
  let tries: number[] = [], endedAt = 0
  const state = () => { const id = itemId(); return id ? (cur?.itemId === id && (cur.state === 'running' || now() - endedAt < SHOW_FOR) ? cur : { itemId: id, state: 'idle' as const, why: null }) : null }
  return {
    state,
    start(id) {
      if (itemId() !== id) return null
      if (cur?.state === 'running') return cur
      const fail = (why: string) => { endedAt = now(); return (cur = { itemId: id, state: 'failed', why }) }
      tries = tries.filter(t => now() - t < DAY)
      if (tries.length >= MAX_TAPS) return fail(`It already tried ${MAX_TAPS} times today.`)
      if (!acquire()) return fail('The daily sync is running. Try again in a few minutes.')
      const at = now()
      tries.push(at)
      cur = { itemId: id, state: 'running', why: null }
      void signin().then(r => {
        if (r.state === 'not-needed') tries = tries.filter(t => t !== at)     // the bank was never contacted
        endedAt = now()
        cur = { itemId: id, state: r.state === 'signed-in' || r.state === 'not-needed' ? r.state : 'failed', why: r.state === 'failed' ? r.why : null }
      }, e => fail((e as Error).message)).finally(release)
      return cur
    },
  }
}
