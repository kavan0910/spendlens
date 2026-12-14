/*
 * Who may talk to this server.
 *  - From the machine itself (localhost): always.
 *  - From anywhere else: only through Tailscale Serve, which authenticates the person on your private network and adds a
 *    "Tailscale-User-Login" header. Public tunnels (ngrok, Cloudflare, Tailscale Funnel) do not add it, so they are refused.
 * The server also listens on 127.0.0.1 only, so nothing on your Wi-Fi can reach it directly.
 */
export interface Verdict { ok: boolean; reason?: string }

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const hostName = (h: string | undefined) => {
  const host = (h ?? '').trim().toLowerCase()
  return host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]
}

export function checkAccess(headers: Record<string, string | string[] | undefined>, env: Record<string, string | undefined> = {}): Verdict {
  const host = hostName(headers.host as string | undefined)
  if (LOCAL.has(host)) return { ok: true }
  const login = String(headers['tailscale-user-login'] ?? '').trim().toLowerCase()
  if (!login) return { ok: false, reason: 'Remote access is only allowed through Tailscale.' }
  const allowed = (env.TAILSCALE_ALLOWED_USERS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  if (allowed.length && !allowed.includes(login)) return { ok: false, reason: 'This Tailscale account is not allowed.' }
  return { ok: true }
}

export const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
}
