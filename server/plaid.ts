import type { BankTxn } from './store.ts'

/* Minimal Plaid REST client (no SDK needed). Docs: https://plaid.com/docs/api/ */

export interface PlaidConfig {
  clientId: string
  secret: string
  env: 'sandbox' | 'production'
  countries: string[]
  redirectUri?: string
  fetchImpl?: typeof fetch
}
export class PlaidError extends Error {
  code: string
  status: number
  constructor(message: string, code: string, status: number) { super(message); this.code = code; this.status = status }
}
export interface RawAccount { account_id: string; name: string; official_name?: string | null; mask?: string | null; type: string; subtype?: string | null; balances?: { current?: number | null; iso_currency_code?: string | null } }
export interface RawTxn {
  transaction_id: string; account_id: string; amount: number; date: string; name?: string; merchant_name?: string | null
  iso_currency_code?: string | null; unofficial_currency_code?: string | null; pending?: boolean
  personal_finance_category?: { primary: string; detailed: string } | null
}
export interface RawHolding { account_id: string; security_id: string; quantity: number; institution_price: number; institution_price_as_of?: string | null; institution_value: number; cost_basis?: number | null; iso_currency_code?: string | null; unofficial_currency_code?: string | null }
export interface RawSecurity { security_id: string; name?: string | null; ticker_symbol?: string | null; type?: string | null; is_cash_equivalent?: boolean | null; iso_currency_code?: string | null; market_identifier_code?: string | null; sector?: string | null; industry?: string | null }
export interface RawInvTxn { investment_transaction_id: string; account_id: string; security_id?: string | null; date: string; name: string; quantity: number; amount: number; price: number; fees?: number | null; type: string; subtype: string; iso_currency_code?: string | null; unofficial_currency_code?: string | null }
export interface InvestmentsResult { accounts: RawAccount[]; holdings: RawHolding[]; securities: RawSecurity[]; transactions: RawInvTxn[] }
export interface SyncResult { added: RawTxn[]; modified: RawTxn[]; removed: { transaction_id: string }[]; cursor: string | null; accounts: RawAccount[] }

export interface Provider {
  syncItem(item: { id: string; accessToken?: string; cursor: string | null; demo?: { key: string; calls: number } }): Promise<SyncResult>
  remove(accessToken: string | undefined): Promise<void>
  /** All accounts of the connection (cheap, no product needed): lets us see RRSP / TFSA / brokerage accounts. */
  accounts?(item: { id: string; accessToken?: string; demo?: { key: string; calls: number } }): Promise<RawAccount[]>
  /** Holdings and investment transactions. Throws ADDITIONAL_CONSENT_REQUIRED until the user grants investments access. */
  investments?(item: { id: string; accessToken?: string; demo?: { key: string; calls: number } }, range: { start: string; end: string }): Promise<InvestmentsResult>
  /**
   * Asks the provider to fetch from the bank right now. /transactions/sync only returns what Plaid already holds, and Plaid
   * itself only checks most banks a few times a day, so without this a purchase from an hour ago usually isn't there yet.
   * The fetch runs in the background on Plaid's side: new transactions show up in /transactions/sync some seconds later.
   */
  refresh?(item: { id: string; accessToken?: string }): Promise<void>
}
export interface PlaidProvider extends Provider {
  env: string
  linkToken(accessToken?: string, opts?: { investments?: boolean }): Promise<string>
  exchange(publicToken: string): Promise<{ accessToken: string; itemId: string }>
  /** The connection's current error code from /item/get (null when healthy). Reads status only; it does not contact the bank. */
  itemError(item: { accessToken?: string }): Promise<string | null>
}

export function createPlaid(cfg: PlaidConfig): PlaidProvider {
  const f = cfg.fetchImpl ?? fetch
  const base = cfg.env === 'production' ? 'https://production.plaid.com' : 'https://sandbox.plaid.com'
  const post = async (path: string, body: Record<string, unknown>) => {
    const r = await f(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: cfg.clientId, secret: cfg.secret, ...body }),
    })
    const j: any = await r.json().catch(() => ({}))
    if (!r.ok) throw new PlaidError(j.error_message || `Plaid request failed (${r.status})`, j.error_code || 'UNKNOWN', r.status)
    return j
  }

  return {
    env: cfg.env,
    async linkToken(accessToken, opts = {}) {
      const body: Record<string, unknown> = {
        client_name: 'SpendLens',
        language: 'en',
        country_codes: cfg.countries,
        user: { client_user_id: 'spendlens-local-user' },
        ...(cfg.redirectUri ? { redirect_uri: cfg.redirectUri } : {}),
      }
      if (accessToken) {
        body.access_token = accessToken            // update mode: re-authenticate an existing connection
        if (opts.investments) body.additional_consented_products = ['investments']   // ...and add permission to read investments
      } else {
        body.products = ['transactions']; body.transactions = { days_requested: 730 }
        body.additional_consented_products = ['investments']   // consent now; Plaid only bills Investments once it is actually used
      }
      return (await post('/link/token/create', body)).link_token as string
    },
    async exchange(publicToken) {
      const j = await post('/item/public_token/exchange', { public_token: publicToken })
      return { accessToken: j.access_token, itemId: j.item_id }
    },
    async syncItem(item) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const added: RawTxn[] = [], modified: RawTxn[] = [], removed: { transaction_id: string }[] = []
        let cursor = item.cursor, accounts: RawAccount[] = []
        try {
          for (;;) {
            const j = await post('/transactions/sync', {
              access_token: item.accessToken, count: 500,
              ...(cursor ? { cursor } : {}),
              options: { include_personal_finance_category: true },
            })
            added.push(...j.added); modified.push(...j.modified); removed.push(...j.removed)
            accounts = j.accounts ?? accounts
            cursor = j.next_cursor
            if (!j.has_more) break
          }
          return { added, modified, removed, cursor, accounts }
        } catch (e) {
          // data changed while paging: start the page sequence again from the saved cursor
          if (e instanceof PlaidError && e.code === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' && attempt < 2) continue
          throw e
        }
      }
      throw new PlaidError('Sync kept changing while paging', 'SYNC_RETRY', 500)
    },
    async itemError(item) { const j = await post('/item/get', { access_token: item.accessToken }); return j.item?.error?.error_code ?? null },
    async refresh(item) { await post('/transactions/refresh', { access_token: item.accessToken }) },
    async accounts(item) { return (await post('/accounts/get', { access_token: item.accessToken })).accounts as RawAccount[] },
    async investments(item, range) {
      const h = await post('/investments/holdings/get', { access_token: item.accessToken })
      const transactions: RawInvTxn[] = []
      for (let offset = 0; ; ) {
        const j = await post('/investments/transactions/get', { access_token: item.accessToken, start_date: range.start, end_date: range.end, options: { count: 500, offset } })
        transactions.push(...j.investment_transactions)
        offset += j.investment_transactions.length
        if (!j.investment_transactions.length || offset >= j.total_investment_transactions) break
      }
      return { accounts: h.accounts, holdings: h.holdings, securities: h.securities, transactions }
    },
    async remove(accessToken) { if (accessToken) await post('/item/remove', { access_token: accessToken }) },
  }
}

/** Provider transaction -> SpendLens shape. SpendLens uses income > 0, expense < 0; Plaid is the reverse. */
export function fromPlaid(t: RawTxn): BankTxn | null {
  if (!t.amount) return null
  return {
    id: `bank:plaid:${t.transaction_id}`,
    accountId: t.account_id,
    date: t.date,
    description: (t.name || t.merchant_name || 'Unknown').replace(/\s+/g, ' ').trim(),
    amount: -t.amount,
    currency: t.iso_currency_code ?? t.unofficial_currency_code ?? null,
    pending: !!t.pending,
    merchant: t.merchant_name ?? null,
    pfc: t.personal_finance_category ? { primary: t.personal_finance_category.primary, detailed: t.personal_finance_category.detailed } : null,
  }
}
