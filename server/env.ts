import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Reads .env and .env.local (without touching process.env). process.env wins over files. */
export function loadEnv(dir = process.cwd()): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of ['.env', '.env.local']) {
    const p = join(dir, f)
    if (!existsSync(p)) continue
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
      if (!m || line.trim().startsWith('#')) continue
      out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) out[k] = v
  return out
}
