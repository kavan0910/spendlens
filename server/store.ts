import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface BankAccount { id: string; name: string; mask: string | null; type: string; subtype: string | null; balance: number | null; currency: string | null }
export interface BankTxn {
  id: string; accountId: string; date: string; description: string; amount: number
  currency: string | null; pending: boolean; merchant: string | null
  pfc: { primary: string; detailed: string } | null
}
export interface Holding { accountId: string; securityId: string; quantity: number; price: number; value: number; costBasis: number | null; currency: string; priceAsOf: string | null }
export interface Security { id: string; name: string; ticker: string | null; type: string; isCash: boolean; currency: string | null; mic: string | null; sector: string | null; industry: string | null }
/** Plaid sign convention: amount > 0 = cash leaves the account (buys), amount < 0 = cash arrives (sells, dividends, deposits). */
export interface InvTxn { id: string; accountId: string; securityId: string | null; date: string; name: string; type: string; subtype: string; quantity: number; price: number; amount: number; fees: number; currency: string | null }
export interface Snapshot { date: string; total: Record<string, number>; accounts: Record<string, number> }
export interface InvestData {
  status: 'ok' | 'consent_required' | 'error'
  error: string | null
  asOf: number | null                 // when holdings/transactions were last pulled
  accounts: BankAccount[]             // the investment accounts (RRSP, TFSA, ...) with balances
  holdings: Holding[]
  securities: Record<string, Security>
  txns: InvTxn[]
  snapshots: Snapshot[]               // one per day, built by the sync job: portfolio value history
}

export interface Item {
  id: string
  provider: 'plaid' | 'demo'
  accessToken?: string
  institution: { name: string; id: string | null }
  accounts: BankAccount[]
  cursor: string | null
  txns: Record<string, BankTxn>
  createdAt: number
  lastSync: number | null
  status: 'new' | 'ok' | 'pending' | 'login_required' | 'error'
  error: string | null
  demo?: { key: string; calls: number }
  invest?: InvestData
  refreshedAt?: number                       // last time we asked Plaid to fetch from the bank right now (/transactions/refresh)
  refreshNote?: string | null                // why that isn't available, when it isn't
  signinAlertAt?: number                     // last "sign in again" email for this connection; cleared once it works again
  signinNeededAt?: number                  // when the sign-in watch first saw this logout
}
/** One Splitwise expense reduced to what SpendLens needs: what the account owner paid and what they owe. */
export interface SwRecord {
  id: number; date: string; description: string; cost: number; currency: string | null; category: string | null
  payment: boolean; groupId: number | null
  paid: number   // what you put in
  owed: number   // your share of it
}
export interface SplitwiseData {
  apiKey: string; userId: number; name: string; currency: string | null; connectedAt: number
  lastSync: number | null; status: 'ok' | 'unauthorized' | 'error'; error: string | null
  cursor: string | null            // newest updated_at seen, so later syncs only fetch changes
  records: Record<number, SwRecord>
}
export interface Data { items: Record<string, Item>; splitwise?: SplitwiseData; settings?: { updatedAt: number; data: import('./settings.ts').Settings }; billImages?: Record<string, { mime: string; size: number; at: number }> }

/** Files too big for the JSON store (bill photos), each encrypted on its own. Names are hashed, so ids never touch the path. */
export interface Blobs { put: (name: string, data: Buffer) => void; get: (name: string) => Buffer | null; del: (name: string) => void }
export interface Store { data: Data; save: () => void; blobs: Blobs }

/**
 * Everything (access tokens, balances, transactions) is encrypted at rest with AES-256-GCM.
 * The key comes from SPENDLENS_SECRET, or is generated once into <dir>/.key (mode 600).
 * Pass dir = null for an in-memory store (tests).
 */
export function createStore(dir: string | null, secret?: string): Store {
  if (!dir) { const data: Data = { items: {} }; const mem = new Map<string, Buffer>(); return { data, save() {}, blobs: { put: (n, d) => { mem.set(n, d) }, get: n => mem.get(n) ?? null, del: n => { mem.delete(n) } } } }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const keyFile = join(dir, '.key')
  let key: Buffer
  if (secret) key = scryptSync(secret, 'spendlens-bank-store', 32)
  else if (existsSync(keyFile)) key = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex')
  else { key = randomBytes(32); writeFileSync(keyFile, key.toString('hex'), { mode: 0o600 }); chmodSync(keyFile, 0o600) }

  const file = join(dir, 'store.enc')
  const encrypt = (text: string) => {
    const iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()])
    return Buffer.concat([iv, c.getAuthTag(), body])
  }
  const decrypt = (buf: Buffer) => {
    const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
    d.setAuthTag(buf.subarray(12, 28))
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')
  }

  const blobDir = join(dir, 'blobs')
  const blobFile = (name: string) => join(blobDir, createHash('sha256').update(name).digest('hex') + '.enc')
  const blobs: Blobs = {
    put(name, buf) {
      mkdirSync(blobDir, { recursive: true, mode: 0o700 })
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([c.update(buf), c.final()])
      const f = blobFile(name), tmp = `${f}.tmp`
      writeFileSync(tmp, Buffer.concat([iv, c.getAuthTag(), body]), { mode: 0o600 })
      renameSync(tmp, f)
    },
    get(name) {
      const f = blobFile(name)
      if (!existsSync(f)) return null
      try {
        const buf = readFileSync(f), d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
        d.setAuthTag(buf.subarray(12, 28))
        return Buffer.concat([d.update(buf.subarray(28)), d.final()])
      } catch { return null }
    },
    del(name) { rmSync(blobFile(name), { force: true }) },
  }

  let data: Data = { items: {} }
  let seen = 0
  const mtime = () => (existsSync(file) ? statSync(file).mtimeMs : 0)
  const reload = () => {
    if (!existsSync(file)) return
    try { data = JSON.parse(decrypt(readFileSync(file))) }
    catch { throw new Error(`Could not decrypt ${file}. If you changed SPENDLENS_SECRET, restore it or delete that file to start over.`) }
    seen = mtime()
  }
  reload()
  return {
    blobs,
    // another dev server / process may have written the file: pick up its changes before using the data
    get data() { if (mtime() !== seen) reload(); return data },
    set data(v) { data = v },
    save() {
      const tmp = `${file}.tmp`
      writeFileSync(tmp, encrypt(JSON.stringify(data)), { mode: 0o600 })
      renameSync(tmp, file)
      seen = mtime()
    },
  }
}
