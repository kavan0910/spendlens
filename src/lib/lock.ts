/**
 * Face ID / Touch ID / device passcode lock, through WebAuthn passkeys.
 * The setting lives on the SpendLens server (/api/lock) so Safari, the Home Screen app and the Mac all follow it;
 * each device registers its own passkey. The device's biometric prompt is the only thing that unlocks.
 * This is a screen lock that stops someone who picks up your phone. It is not a server login.
 */
export interface LockCredential { id: string; rpId: string; label: string; createdAt: string; lastUsed: string | null }
export interface LockState { required: boolean; awayMin: number; credentials: LockCredential[] }

const LEGACY = 'spendlens:lock'          // older builds: one passkey ID kept in this browser only
const CACHE = 'spendlens:lock-state'     // last known server setting, so the lock shows before the network answers
const EMPTY: LockState = { required: false, awayMin: 1, credentials: [] }

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n))
const host = () => location.hostname.toLowerCase()

export const cachedLock = (): LockState | null => { try { const s = localStorage.getItem(CACHE); return s ? JSON.parse(s) : null } catch { return null } }
const remember = (s: LockState) => { try { localStorage.setItem(CACHE, JSON.stringify(s)) } catch { /* private mode */ } return s }

async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<LockState> {
  const r = await fetch('/api/lock' + path, { method, headers: { 'content-type': 'application/json', ...(method === 'POST' ? { 'x-spendlens': '1' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const j = await r.json().catch(() => null)
  if (!r.ok || !j) throw new Error(j?.error ?? `Lock settings unavailable (${r.status})`)
  return remember(j as LockState)
}

/** The server's setting. A passkey from an older build (kept only in this browser) is carried over once. */
export async function fetchLock(): Promise<LockState> {
  let s = await call('GET', '/')
  let legacy: string | null = null
  try { legacy = localStorage.getItem(LEGACY) } catch { /* ignore */ }
  if (legacy) {
    if (!s.credentials.some(c => c.id === legacy)) s = await call('POST', '/credential', { id: legacy, rpId: host(), label: deviceLabel(), enable: s.credentials.length === 0 })
    try { localStorage.removeItem(LEGACY) } catch { /* ignore */ }
  }
  return s
}

/** Passkeys this device can use (a passkey belongs to the web address it was made on). */
export const mine = (s: LockState) => s.credentials.filter(c => c.rpId === host())

export function deviceLabel(): string {
  const ua = navigator.userAgent
  const app = (navigator as unknown as { standalone?: boolean }).standalone || matchMedia('(display-mode: standalone)').matches
  const dev = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'This device'
  const where = app ? 'Home Screen app' : /CriOS|Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'browser'
  return `${dev} · ${where}`
}

export async function lockSupported(): Promise<boolean> {
  try {
    return window.isSecureContext && !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
  } catch { return false }
}

/** Registers a passkey on this device (asks for Face ID / passcode) and saves it. enable=true also turns the lock on. */
export async function addThisDevice(enable: boolean): Promise<LockState> {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: rand(32),
      rp: { name: 'SpendLens' },
      user: { id: rand(16), name: 'spendlens', displayName: 'SpendLens' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      timeout: 60_000,
    },
  }) as PublicKeyCredential | null
  if (!cred) throw new Error('Face ID setup was cancelled.')
  return call('POST', '/credential', { id: b64(cred.rawId), rpId: host(), label: deviceLabel(), enable })
}

export class NoPasskeyHere extends Error { constructor() { super('Face ID is not set up on this device yet.'); this.name = 'NoPasskeyHere' } }

/** Resolves when the person passes the device check; throws if they cancel, it fails, or this device has no passkey. */
export async function unlock(s: LockState): Promise<void> {
  const list = mine(s)
  if (!list.length) throw new NoPasskeyHere()
  const got = await navigator.credentials.get({
    publicKey: {
      challenge: rand(32),
      allowCredentials: list.map(c => ({ type: 'public-key' as const, id: unb64(c.id), transports: ['internal' as AuthenticatorTransport, 'hybrid' as AuthenticatorTransport] })),
      userVerification: 'required',
      timeout: 60_000,
    },
  }) as PublicKeyCredential | null
  if (!got) throw new Error('Unlock was cancelled.')
  call('POST', '/used', { id: b64(got.rawId) }).catch(() => {})
}

/** Turning the lock off, changing it or removing a device needs a successful unlock first, so a borrowed phone cannot. */
export async function setLock(s: LockState, change: { required?: boolean; awayMin?: number }): Promise<LockState> {
  if (s.required) await unlock(s)
  return call('POST', '/settings', change)
}
export async function removeDevice(s: LockState, id: string): Promise<LockState> {
  if (s.required) await unlock(s)
  return call('POST', '/remove', { id })
}
export const lockNow = () => window.dispatchEvent(new Event('spendlens:lock-now'))
export { EMPTY as NO_LOCK }
