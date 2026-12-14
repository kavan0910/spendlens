export interface Txn {
  id: string
  date: string // YYYY-MM-DD
  description: string
  amount: number // signed: income > 0, expense < 0
  category: string
  source: string // file name, or institution name for connected accounts
  account?: string // connected accounts: e.g. "Demo Gold Card ••1007"
  accountId?: string
  pending?: boolean
  currency?: string | null
  manual?: boolean // category was chosen by the user: never overwritten by automatic categorisation
  covered?: string // a bank row that a Splitwise row replaces (its id): left out of every total so a split bill is counted once, at your share
  cardPaid?: string // a card bill payment whose card is connected (id of the card's "payment received" row): the card's purchases are already counted, so this is left out of every total
  swPaid?: boolean // Splitwise row for an expense you paid up front (it should have a bank row)
}

export interface ImportReport {
  file: string
  rows: number          // transactions recognised
  skipped: number       // non-empty rows that could not be understood
  from: string
  to: string
  checked: number       // rows verifiable against the running balance column (0 = no balance column)
  matched: number       // of those, rows whose amount equals the balance change
  duplicates?: number   // rows that were already imported and therefore skipped
  at: number
}
