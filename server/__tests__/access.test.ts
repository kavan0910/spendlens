import { describe, expect, it } from 'vitest'
import { checkAccess } from '../access.ts'
import { buildServicePlist, SERVICE_LABEL, servicePlistPath } from '../schedule.ts'

describe('who may reach the server', () => {
  it('always allows the machine itself', () => {
    for (const host of ['localhost:4173', '127.0.0.1:4173', '[::1]:4173', 'LOCALHOST']) expect(checkAccess({ host }).ok).toBe(true)
  })
  it('refuses a remote host that did not come through Tailscale (public tunnels, a spoofed Host, DNS rebinding)', () => {
    for (const host of ['abc123.ngrok-free.app', 'myapp.trycloudflare.com', 'evil.example', '192.168.1.20:4173', 'attacker.com']) {
      expect(checkAccess({ host }).ok).toBe(false)
      expect(checkAccess({ host, 'tailscale-user-login': '' }).ok).toBe(false)
      expect(checkAccess({ host, 'tailscale-user-login': '   ' }).ok).toBe(false)
    }
  })
  it('allows a remote host when Tailscale Serve has authenticated the person', () => {
    expect(checkAccess({ host: 'mac.tail1234.ts.net', 'tailscale-user-login': 'me@example.com' }).ok).toBe(true)
  })
  it('can be limited to specific Tailscale accounts, case insensitively', () => {
    const env = { TAILSCALE_ALLOWED_USERS: 'Me@Example.com, other@example.com' }
    const h = (login: string) => ({ host: 'mac.tail1234.ts.net', 'tailscale-user-login': login })
    expect(checkAccess(h('me@example.com'), env).ok).toBe(true)
    expect(checkAccess(h('OTHER@example.com'), env).ok).toBe(true)
    expect(checkAccess(h('stranger@example.com'), env)).toMatchObject({ ok: false })
    expect(checkAccess({ host: 'localhost' }, env).ok).toBe(true)                    // local use is unaffected by the list
  })
})

describe('background service', () => {
  it('builds a launchd agent that starts at login and restarts if it stops', () => {
    const p = buildServicePlist({ node: '/opt/node/bin/node', script: '/p/server/start.ts', cwd: '/p', logFile: '/p/server.log' })
    expect(p).toContain(`<string>${SERVICE_LABEL}</string>`)
    expect(p).toContain('<key>RunAtLoad</key><true/>')
    expect(p).toContain('<key>KeepAlive</key><true/>')
    expect(p).not.toContain('caffeinate')
    expect(servicePlistPath('/Users/x')).toBe(`/Users/x/Library/LaunchAgents/${SERVICE_LABEL}.plist`)
  })
  it('optionally keeps the Mac awake, and escapes paths', () => {
    const p = buildServicePlist({ node: '/n & m/node', script: '/p/start.ts', cwd: '/p', logFile: '/l', keepAwake: true })
    expect(p).toContain('<string>/usr/bin/caffeinate</string>')
    expect(p).toContain('<string>-i</string>')
    expect(p).toContain('/n &amp; m/node')
  })
})
