import { join } from 'node:path'
import { createBankApi } from './api.ts'
import { createDemo } from './demo.ts'
import { createPlaid } from './plaid.ts'
import { createSplitwise } from './splitwise.ts'
import { createMarket } from './market.ts'
import { createStore } from './store.ts'
import { createMailer } from './markets/mailer.ts'
import { createMarketsApi } from './markets/api.ts'
import { createMarketsStore } from './markets/store.ts'
import { createTradingApi } from './trading.ts'
import { createCouchApi } from './couch.ts'
import { createLockApi } from './lock.ts'

/** Wires the bank dependencies from environment variables. Plaid is optional: without keys only the demo bank is available. */
export function buildBankDeps(env: Record<string, string>, root = process.cwd()) {
  const store = createStore(join(root, 'server', 'data'), env.SPENDLENS_SECRET || undefined)
  const plaid = env.PLAID_CLIENT_ID && env.PLAID_SECRET
    ? createPlaid({
        clientId: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET,
        env: env.PLAID_ENV === 'production' ? 'production' : 'sandbox',
        countries: (env.PLAID_COUNTRIES || 'CA,US').split(',').map(s => s.trim()).filter(Boolean),
        redirectUri: env.PLAID_REDIRECT_URI || undefined,
      })
    : null
  return { store, plaid, mail: createMailer(env), demo: createDemo(), splitwise: createSplitwise(), market: createMarket({ avKey: env.ALPHAVANTAGE_KEY || undefined, finnhubKey: env.FINNHUB_KEY || undefined, finnhubBase: env.FINNHUB_BASE_URL || undefined, cacheFile: join(root, 'server', 'data', 'market-cache.json') }) }
}

export function buildBankApi(env: Record<string, string>, root = process.cwd()) {
  return createBankApi(buildBankDeps(env, root))
}

/** Markets (watchlist, charts, signals, forecast). One store shared by the API and the background scanner. */
export function buildMarkets(env: Record<string, string>, root = process.cwd()) {
  return createMarketsApi(createMarketsStore(join(root, 'server', 'data')), env)
}

/** Trading agents (TradingAgents analyses and a paper account; never real orders). */
/** Face ID lock setting shared by Safari, the Home Screen app and the Mac. */
export function buildLock(root = process.cwd()) {
  return createLockApi(root)
}

export function buildTrading(env: Record<string, string>, root = process.cwd()) {
  return createTradingApi(env, root)
}

/** Couch Investor agent (Claude Code subagent built from the Couch Investor YouTube channel; research only). */
export function buildCouch(env: Record<string, string>, root = process.cwd()) {
  return createCouchApi(env, root)
}
