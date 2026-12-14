import type { InvestmentsResult, Provider, RawAccount, RawHolding, RawInvTxn, RawSecurity, RawTxn, SyncResult } from './plaid.ts'

/* A simulated bank so the whole pipeline (connect, sync, pending -> posted, transfers between accounts)
   can be tried and tested without live credentials. Data is deterministic and Plaid-shaped. */

const hash = (s: string) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0 }
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const money = (n: number) => Math.round(n * 100) / 100
const PAYMENT = 750
const PRIMARIES = ['INCOME', 'TRANSFER_OUT', 'TRANSFER_IN', 'LOAN_PAYMENTS', 'RENT_AND_UTILITIES', 'FOOD_AND_DRINK', 'ENTERTAINMENT', 'TRANSPORTATION', 'GENERAL_MERCHANDISE', 'TRAVEL']

export const DEMO_INSTITUTIONS: Record<string, string> = { bank: 'Demo Bank (simulated)', card: 'Demo Card (simulated)', invest: 'Demo Invest (simulated)' }

const SECURITIES: RawSecurity[] = [
  { security_id: 'sec-vfv', name: 'Vanguard S&P 500 Index ETF', ticker_symbol: 'VFV', type: 'etf', iso_currency_code: 'CAD', market_identifier_code: 'XTSE' },
  { security_id: 'sec-xeqt', name: 'iShares Core Equity ETF Portfolio', ticker_symbol: 'XEQT', type: 'etf', iso_currency_code: 'CAD', market_identifier_code: 'XTSE' },
  { security_id: 'sec-shop', name: 'Shopify Inc.', ticker_symbol: 'SHOP', type: 'equity', iso_currency_code: 'CAD', market_identifier_code: 'XTSE', sector: 'Technology' },
  { security_id: 'sec-aapl', name: 'Apple Inc.', ticker_symbol: 'AAPL', type: 'equity', iso_currency_code: 'USD', market_identifier_code: 'XNAS', sector: 'Technology' },
  { security_id: 'sec-nvda', name: 'NVIDIA Corporation', ticker_symbol: 'NVDA', type: 'equity', iso_currency_code: 'USD', market_identifier_code: 'XNAS', sector: 'Technology' },
  { security_id: 'sec-cash', name: 'Cash', ticker_symbol: null, type: 'cash', is_cash_equivalent: true, iso_currency_code: 'CAD' },
]
// [account, security, quantity, price, total cost]
const POSITIONS: [string, string, number, number, number][] = [
  ['tfsa', 'sec-vfv', 120, 138.2, 14400], ['tfsa', 'sec-xeqt', 300, 36.5, 10200], ['tfsa', 'sec-cash', 220, 1, 220],
  ['rrsp', 'sec-aapl', 12, 232, 2300], ['rrsp', 'sec-nvda', 20, 148, 1900],
  ['open', 'sec-shop', 25, 168, 2900], ['open', 'sec-cash', 90, 1, 90],
]
const demoInvAccounts = (id: string): RawAccount[] => {
  const val = (acc: string) => POSITIONS.filter(p => p[0] === acc).reduce((a, p) => a + p[2] * p[3], 0)
  return [
    { account_id: `${id}-tfsa`, name: 'TFSA', mask: '3341', type: 'investment', subtype: 'tfsa', balances: { current: money(val('tfsa')), iso_currency_code: 'CAD' } },
    { account_id: `${id}-rrsp`, name: 'RRSP', mask: '5520', type: 'investment', subtype: 'rrsp', balances: { current: money(val('rrsp')), iso_currency_code: 'USD' } },
    { account_id: `${id}-open`, name: 'Non-registered', mask: '9013', type: 'investment', subtype: 'brokerage', balances: { current: money(val('open')), iso_currency_code: 'CAD' } },
  ]
}
function demoInvestments(item: { id: string }, now: Date): InvestmentsResult {
  const id = item.id
  const ccy = (sec: string) => SECURITIES.find(x => x.security_id === sec)!.iso_currency_code!
  const holdings: RawHolding[] = POSITIONS.map(([acc, sec, q, p, cost]) => ({
    account_id: `${id}-${acc}`, security_id: sec, quantity: q, institution_price: p, institution_value: money(q * p), cost_basis: cost,
    iso_currency_code: ccy(sec), institution_price_as_of: ymd(now),
  }))
  const r = rng(hash(`${id}:inv`))
  const tx: RawInvTxn[] = []
  let n = 0
  const add = (acc: string, sec: string | null, date: Date, name: string, type: string, subtype: string, q: number, price: number, amount: number) =>
    tx.push({ investment_transaction_id: `${id}-v${n++}`, account_id: `${id}-${acc}`, security_id: sec, date: ymd(date), name, type, subtype, quantity: q, price, amount: money(amount), fees: 0, iso_currency_code: sec ? ccy(sec) : 'CAD' })
  // opening balances, so deposits roughly equal what the positions cost (a coherent story: ~flat since purchase)
  add('tfsa', null, new Date(now.getFullYear(), now.getMonth() - 12, 2), 'Deposit', 'cash', 'deposit', 0, 0, -18820)
  add('rrsp', null, new Date(now.getFullYear(), now.getMonth() - 12, 2), 'Contribution', 'cash', 'contribution', 0, 0, -2400)
  for (let m = 11; m >= 0; m--) {
    const d = new Date(now.getFullYear(), now.getMonth() - m, 3)
    if (d > now) continue
    const sec = m % 3 === 0 ? 'sec-xeqt' : 'sec-vfv'
    const price = sec === 'sec-vfv' ? 120 + (11 - m) * 1.6 : 31 + (11 - m) * 0.45
    add('tfsa', null, d, 'Deposit', 'cash', 'deposit', 0, 0, -500)
    const qty = Math.floor(500 / price)
    add('tfsa', sec, new Date(d.getTime() + 864e5), `Buy ${sec === 'sec-vfv' ? 'VFV' : 'XEQT'}`, 'buy', 'buy', qty, price, qty * price)
    if (m % 3 === 1) add('tfsa', sec, new Date(d.getTime() + 20 * 864e5), 'Dividend', 'cash', 'dividend', 0, 0, -money(18 + r() * 12))
    if (m % 2 === 0) {
      add('rrsp', null, d, 'Contribution', 'cash', 'contribution', 0, 0, -300)
      const s2 = m % 4 === 0 ? 'sec-aapl' : 'sec-nvda'; const p2 = s2 === 'sec-aapl' ? 190 + (11 - m) * 3.5 : 110 + (11 - m) * 3.2
      add('rrsp', s2, new Date(d.getTime() + 864e5), `Buy ${s2 === 'sec-aapl' ? 'AAPL' : 'NVDA'}`, 'buy', 'buy', 1, p2, p2)
    }
  }
  add('open', null, new Date(now.getFullYear(), now.getMonth() - 8, 12), 'Deposit', 'cash', 'deposit', 0, 0, -2900)
  add('open', 'sec-shop', new Date(now.getFullYear(), now.getMonth() - 8, 13), 'Buy SHOP', 'buy', 'buy', 25, 116, 2900)
  add('tfsa', null, new Date(now.getFullYear(), now.getMonth() - 6, 28), 'Account fee', 'fee', 'account fee', 0, 0, 4.5)
  return { accounts: demoInvAccounts(id), holdings, securities: SECURITIES, transactions: tx }
}

export function createDemo(now: () => Date = () => new Date()): Provider {
  return {
    async syncItem(item): Promise<SyncResult> {
      const key = item.demo?.key ?? 'bank'
      const calls = item.demo?.calls ?? 0
      if (key === 'invest') {      // brokerage login: the cash account only; holdings come from investments()
        const cashAcc: RawAccount = { account_id: `${item.id}-cash`, name: 'Cash', mask: '0599', type: 'depository', subtype: 'checking', balances: { current: 0, iso_currency_code: 'CAD' } }
        return { added: [], modified: [], removed: [], cursor: `demo-${calls}`, accounts: [cashAcc] }
      }
      const chq = `${item.id}-chq`, sav = `${item.id}-sav`, card = `${item.id}-card`
      const accounts: RawAccount[] = key === 'card'
        ? [{ account_id: card, name: 'Demo Gold Card', official_name: 'Demo Gold Card', mask: '1007', type: 'credit', subtype: 'credit card', balances: { current: 1240.55, iso_currency_code: 'CAD' } }]
        : [
            { account_id: chq, name: 'Chequing', mask: '4821', type: 'depository', subtype: 'checking', balances: { current: 5120.4, iso_currency_code: 'CAD' } },
            { account_id: sav, name: 'Savings', mask: '1177', type: 'depository', subtype: 'savings', balances: { current: 8400, iso_currency_code: 'CAD' } },
          ]
      const out: RawTxn[] = []
      let n = 0
      const add = (account_id: string, date: Date, name: string, amount: number, detailed: string, merchant?: string) => {
        const primary = PRIMARIES.find(p => detailed.startsWith(p + '_')) ?? detailed
        out.push({
          transaction_id: `${item.id}-t${n++}`, account_id, amount: money(amount), date: ymd(date), name, merchant_name: merchant ?? null,
          iso_currency_code: 'CAD', pending: false, personal_finance_category: { primary, detailed },
        })
      }

      if (calls === 0) {
        const r = rng(hash(`${item.id}:${key}`))
        const today = now()
        const start = new Date(today); start.setDate(start.getDate() - 90)
        for (const d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
          const day = d.getDate(), dow = d.getDay()
          const at = new Date(d)
          if (key === 'bank') {
            if (day === 1 || day === 15) add(chq, at, 'ACME CORP PAYROLL', -2100, 'INCOME_WAGES')
            if (day === 3) add(chq, at, 'E-TRANSFER RENT LANDLORD', 1800, 'RENT_AND_UTILITIES_RENT')
            if (day === 5) add(chq, at, 'ROGERS WIRELESS', 95, 'RENT_AND_UTILITIES_TELEPHONE', 'Rogers')
            if (day === PAYMENT % 28 - 2) add(chq, at, 'AMEX PAYMENT', PAYMENT, 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT')
            if (day === 25) add(chq, at, 'REMITLY CANADA', 500, 'TRANSFER_OUT_OTHER_TRANSFER_OUT', 'Remitly')
            if (day === 10) { add(chq, at, 'TRANSFER TO SAVINGS', 300, 'TRANSFER_OUT_ACCOUNT_TRANSFER'); add(sav, at, 'TRANSFER FROM CHEQUING', -300, 'TRANSFER_IN_ACCOUNT_TRANSFER') }
            if (dow === 6) add(chq, at, 'LOBLAWS', money(60 + r() * 80), 'FOOD_AND_DRINK_GROCERIES', 'Loblaws')
          } else {
            if (day === PAYMENT % 28 - 2 + 1) add(card, at, 'PAYMENT RECEIVED - THANK YOU', -PAYMENT, 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT')
            if (day === 8) add(card, at, 'NETFLIX.COM', 16.49, 'ENTERTAINMENT_TV_AND_MOVIES', 'Netflix')
            if (day === 12) add(card, at, 'SPOTIFY', 11.99, 'ENTERTAINMENT_MUSIC_AND_AUDIO', 'Spotify')
            if (r() < 0.45) add(card, at, 'STARBUCKS', money(4 + r() * 5), 'FOOD_AND_DRINK_COFFEE', 'Starbucks')
            if (r() < 0.18) add(card, at, 'UBER *TRIP', money(12 + r() * 23), 'TRANSPORTATION_TAXIS_AND_RIDE_SHARES', 'Uber')
            if (r() < 0.15) add(card, at, 'AMAZON.CA', money(20 + r() * 100), 'GENERAL_MERCHANDISE_ONLINE_MARKETPLACES', 'Amazon')
            if (r() < 0.1) add(card, at, 'UBER EATS', money(25 + r() * 25), 'FOOD_AND_DRINK_RESTAURANT', 'Uber Eats')
            if (r() < 0.06) add(card, at, 'SHELL', money(45 + r() * 25), 'TRANSPORTATION_GAS', 'Shell')
            if (day === 18 && d.getMonth() % 3 === 0) add(card, at, 'AIR CANADA', money(280 + r() * 240), 'TRAVEL_FLIGHTS', 'Air Canada')
          }
        }
        return { added: out, modified: [], removed: [], cursor: 'demo-0', accounts }
      }

      // Later syncs simulate "real time": last time's pending purchase posts, and a new pending one appears.
      const r = rng(hash(`${item.id}:live:${calls}`))
      const acct = key === 'card' ? card : chq
      const removed: { transaction_id: string }[] = []
      const today = now()
      if (calls >= 2) {
        const prev = rng(hash(`${item.id}:live:${calls - 1}`))
        const amt = money(8 + prev() * 60)
        removed.push({ transaction_id: `${item.id}-live-${calls - 1}` })
        out.push({ transaction_id: `${item.id}-live-${calls - 1}-posted`, account_id: acct, amount: amt, date: ymd(today), name: key === 'card' ? 'SHELL' : 'LOBLAWS', merchant_name: key === 'card' ? 'Shell' : 'Loblaws', iso_currency_code: 'CAD', pending: false, personal_finance_category: { primary: key === 'card' ? 'TRANSPORTATION' : 'FOOD_AND_DRINK', detailed: key === 'card' ? 'TRANSPORTATION_GAS' : 'FOOD_AND_DRINK_GROCERIES' } })
      }
      out.push({ transaction_id: `${item.id}-live-${calls}`, account_id: acct, amount: money(8 + r() * 60), date: ymd(today), name: key === 'card' ? 'SHELL' : 'LOBLAWS', merchant_name: key === 'card' ? 'Shell' : 'Loblaws', iso_currency_code: 'CAD', pending: true, personal_finance_category: { primary: key === 'card' ? 'TRANSPORTATION' : 'FOOD_AND_DRINK', detailed: key === 'card' ? 'TRANSPORTATION_GAS' : 'FOOD_AND_DRINK_GROCERIES' } })
      return { added: out, modified: [], removed, cursor: `demo-${calls}`, accounts }
    },
    async remove() {},
    async accounts(item) { return item.demo?.key === 'invest' ? demoInvAccounts(item.id) : [] },
    async investments(item) { return demoInvestments(item, now()) },
  }
}
