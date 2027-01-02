/** How a category behaves in the totals:
 *  income   – money in that counts as income
 *  expense  – counts as spending
 *  saving   – counts as saved/invested (not spending)
 *  transfer – ignored everywhere (own-account moves, the "payment received" line on the card itself) */
export type Kind = 'income' | 'expense' | 'saving' | 'transfer'
export interface Category { name: string; color: string; kind: Kind }

export const BUILTIN: Category[] = [
  { name: 'Salary', color: '#5b8a5a', kind: 'income' },
  { name: 'Other Income', color: '#4f9a8c', kind: 'income' },
  { name: 'Investments', color: '#8a77b0', kind: 'saving' },
  { name: 'Housing', color: '#6b8fb5', kind: 'expense' },
  { name: 'Groceries', color: '#8fa04a', kind: 'expense' },
  { name: 'Dining', color: '#d9803f', kind: 'expense' },
  { name: 'Transport', color: '#d9a441', kind: 'expense' },
  { name: 'Shopping', color: '#c7708f', kind: 'expense' },
  { name: 'Subscriptions', color: '#a67cb5', kind: 'expense' },
  { name: 'Utilities', color: '#5aa5b0', kind: 'expense' },
  { name: 'Health', color: '#c75c52', kind: 'expense' },
  { name: 'Travel', color: '#6aa0c8', kind: 'expense' },
  { name: 'Entertainment', color: '#b868a8', kind: 'expense' },
  { name: 'Education', color: '#7a82bd', kind: 'expense' },
  { name: 'Fees & Charges', color: '#9a9486', kind: 'expense' },
  { name: 'Person Transfers', color: '#b08968', kind: 'expense' },
  { name: 'Paid me back', color: '#6f9f7a', kind: 'expense' },   // what someone owed you: it lowers your spending, like a refund
  { name: 'Credit Card Payments', color: '#5f7fa8', kind: 'expense' },
  { name: 'Transfers', color: '#7d786d', kind: 'transfer' },
  { name: 'Cash', color: '#a8a29e', kind: 'expense' },
  { name: 'Other', color: '#8a857a', kind: 'expense' },
]

/** Live list = built-ins + the user's custom categories (mutated in place so importers stay in sync). */
export const CATEGORIES: Category[] = [...BUILTIN]
const meta = new Map<string, Category>(BUILTIN.map(c => [c.name, c]))
export function setCustomCategories(custom: Category[]) {
  CATEGORIES.length = 0
  CATEGORIES.push(...BUILTIN, ...custom.filter(c => !BUILTIN.some(b => b.name === c.name)))
  meta.clear()
  for (const c of CATEGORIES) meta.set(c.name, c)
}
export const PAID_BACK = 'Paid me back'
/** A remembered category for one amount: only money coming in can be a repayment, so what you send that person stays spending. */
export const ruleFor = (cat: string, amount: number) => (cat === PAID_BACK && amount < 0 ? 'Person Transfers' : cat)
export const isBuiltin = (name: string) => BUILTIN.some(c => c.name === name)
export const kindOf = (name: string): Kind => meta.get(name)?.kind ?? 'expense'
export const catColor = (n: string) => meta.get(n)?.color ?? '#8a857a'

const CUSTOM_COLORS = ['#2563eb', '#db2777', '#0d9488', '#7c3aed', '#ea580c', '#65a30d', '#0891b2', '#be123c', '#ca8a04', '#4f46e5']
export const customColor = (index: number) => CUSTOM_COLORS[index % CUSTOM_COLORS.length]

/** Money-sending services: the money goes to another person (often abroad), never to one of your own accounts. */
export const REMITTANCE = /remitly|western union|moneygram|\bwise\.com\b|\btransferwise\b|xoom/i

const RULES: [string, RegExp][] = [
  // insurers first: their premiums are a cost, their claim payouts ("Direct deposit from SUN LIFE") reduce that cost; neither is salary
  ['Health', /sun ?life|manulife|canada life|equitable life|great-?west life|green ?shield|blue ?cross|desjardins insurance/i],
  ['Salary', /\b(salary|payroll|wages|stipend)\b|\bsal\b|direct dep/i],
  // paying a card bill from a bank account counts as spending (the card's own "payment received" line stays a Transfer)
  ['Credit Card Payments', /amex bill|amex payment|american express (bill|payment)|credit card (payment|bill)|\bcc payment|card payment received|payment received/i],
  ['Investments', /zerodha|groww|upstox|mutual fund|\bsip\b|vanguard|fidelity|robinhood|coinbase|binance|brokerage|\bppf\b|\bnps\b|indmoney|kuvera/i],
  ['Housing', /\brent\b|landlord|mortgage|\bemi\b|home loan|maintenance|\bhousing\b/i],
  ['Groceries', /grocer|supermarket|walmart|kroger|tesco|aldi|costco|whole foods|bigbasket|blinkit|zepto|instamart|dmart|reliance fresh|trader joe|sainsbury/i],
  ['Dining', /restaurant|\bcafe\b|coffee|starbucks|mcdonald|\bkfc\b|domino|pizza|burger|swiggy|zomato|doordash|uber ?eats|deliveroo|subway|chipotle|bakery|\bdining\b/i],
  ['Transport', /\buber\b|\bola\b|lyft|\btaxi\b|\bmetro\b|\bfuel\b|petrol|diesel|\bshell\b|\bbp\b|chevron|gas station|parking|\btoll\b|fastag|irctc|railway|transit|rapido/i],
  ['Subscriptions', /netflix|spotify|prime video|youtube|disney|hotstar|apple\.com|icloud|google (one|storage)|adobe|notion|chatgpt|openai|anthropic|github|dropbox|subscription|membership|\bhulu\b|\bhbo\b/i],
  ['Utilities', /laundr|coinamatic|electric|water bill|gas bill|internet|broadband|wifi|airtel|\bjio\b|vodafone|verizon|t-mobile|at&t|comcast|utility|recharge|bescom|bill pay/i],
  ['Health', /pharm|hospital|clinic|doctor|medic|dental|apollo|\b1mg\b|practo|\bhealth|insurance|\bgym\b|fitness|cult\.fit|fit4less|barber|hair salon/i],
  ['Travel', /airline|airways|indigo|emirates|flight|hotel|airbnb|booking\.com|makemytrip|expedia|hostel|resort|goibibo/i],
  ['Entertainment', /cinema|movie|\bpvr\b|\binox\b|bookmyshow|steam|playstation|xbox|nintendo|concert|\bgames?\b/i],
  ['Education', /tuition|university|college|\bschool\b|\bcourses?\b|udemy|coursera|\bbooks?\b/i],
  ['Shopping', /simons|\bwinners\b|homesense|marshalls|dollarama|uniqlo|amazon|flipkart|myntra|ebay|etsy|\btarget\b|zara|h&m|nike|adidas|ikea|best buy|aliexpress|ajio|nykaa|\bmall\b|\bstore\b|\bshop(ping)?\b/i],
  ['Fees & Charges', /\bfees?\b|\bcharges?\b|penalty|interest charged|overdraft|\bgst\b|\btax\b|late payment/i],
  ['Cash', /\batm\b|cash withdrawal|cash wdl|\bnwd\b/i],
  // e-Transfers / sends to other people are real money out (or back in); they net out if the same person pays you back
  ['Person Transfers', new RegExp(`e-?transfer|${REMITTANCE.source}`, 'i')],
  ['Transfers', /\bcard load\b|\btransfer\b|\bneft\b|\bimps\b|\brtgs\b|zelle|venmo|paypal|cash app|\bwire\b|\bself\b/i],
]

export function categorize(desc: string, amount: number): string {
  for (const [cat, re] of RULES) {
    if (re.test(desc)) {
      if (cat === 'Salary' && amount < 0) continue
      if (cat === 'Credit Card Payments' && amount > 0) return 'Transfers'
      return cat
    }
  }
  if (amount > 0) return 'Other Income'
  return 'Other'
}

/** Clean a raw bank description into a readable merchant name. */
const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, c => c.toUpperCase())

/** e-Transfers are about *who*, not "Interac e-Transfer": give each payee its own key so rules stay per person. */
export const E_TRANSFER = /e-?transfer/i
export function payeeOf(desc: string): string | null {
  const m = desc.match(/e-?transfer\s*(?:sent to|received from|to|from)\s+(.+)$/i)
  if (!m) return null
  const name = m[1].replace(/\s+/g, ' ').replace(/\s*[#*]?\d{4,}.*$/, '').trim()
  return name ? titleCase(name) : null
}

/** Bank wording in front of the real payee/payer. */
const GENERIC_PREFIX = /^\s*(auto-?(withdrawal|deposit)|direct deposit|pre-?authori[sz]ed (debit|payment|deposit))\s+(by|from|to)\s+/i
/**
 * Merchant keys an older version produced from that wording alone, so one rule caught every payee behind it
 * (a rule meant for "WS Investments" also re-labelled Amex bill payments, phone bills...). They are retired.
 */
export const RETIRED_KEYS = new Set(['Auto Withdrawal By', 'Auto Withdrawal From', 'Auto Withdrawal To', 'Auto Deposit By', 'Auto Deposit From', 'Auto Deposit To', 'Direct Deposit From', 'Direct Deposit By', 'Direct Deposit To'])
export const hadRetiredKey = (desc: string) => GENERIC_PREFIX.test(desc)

export function merchantOf(desc: string): string {
  const payee = payeeOf(desc)
  if (payee) return `E-Transfer ${payee}`
  // "Auto-withdrawal by WS Investments" / "...by AMEX BILL PYMT" are different payees: key on the payee, not the prefix
  let s = desc.replace(GENERIC_PREFIX, '')
    .replace(/\b(upi|neft|imps|rtgs|pos|ach|debit|credit|card|purchase|payment|txn|ref|no|id)\b[\s:\-\/]*/gi, ' ')
    .replace(/[0-9]{4,}/g, ' ')
    .replace(/[@*#\/\\_\-:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) s = desc.trim()
  return s.split(' ').slice(0, 3).join(' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase())
}
