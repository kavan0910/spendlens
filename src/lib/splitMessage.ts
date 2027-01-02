import { expensesOf, homeShares, itemBill, nativeShares, paymentHome, paymentsOf, cents, type PersonBalance, type SplitProfile, type Splits, type SplitTrip } from './split.ts'

/* The message a friend gets: what they had, what it cost, and how to pay you back. Plain text, for email, Messages or copying. */

/** "CA$12.00", "US$12.00": with two kinds of dollar around, the currency is always spelled out. Takes cents. */
export const plain = (n: number, c: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency: c }).format(n / 100).replace(/^(-?)\$/, '$1US$')
const day = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

/** Everything behind one friend's balance, line by line. */
export function breakdown(splits: Splits, trip: SplitTrip, b: PersonBalance): string[] {
  const id = b.person.id, out: string[] = []
  for (const e of expensesOf(splits, trip.id).reverse()) {
    const n = nativeShares(e)?.[id]
    if (!n) continue
    const h = homeShares(e, trip)
    const inHome = e.currency === trip.home ? '' : h ? ` = ${plain(h[id] ?? 0, trip.home)}` : ' (rate still to be set)'
    const head = `${day(e.date)}, ${e.description} (${e.method})`
    if (e.split.mode !== 'items') { out.push(`${head}: ${plain(n, e.currency)}${inHome}`); continue }
    out.push(`${head}:`)
    for (const l of itemBill(e.split).people[id].lines) {
      const extra = l.extra ? `, ${l.extra > 0 ? `plus ${plain(l.extra, e.currency)} tip and fees` : `minus ${plain(-l.extra, e.currency)} discount`} = ${plain(l.after, e.currency)}` : ''
      out.push(`  ${l.name}${l.sharedBy > 1 ? ` (your part, shared by ${l.sharedBy})` : ''}: ${plain(l.before, e.currency)} before tax, ${plain(l.tax, e.currency)} tax, ${plain(l.before + l.tax, e.currency)} after tax${extra}`)
    }
    out.push(`  Your total: ${plain(n, e.currency)}${inHome}`)
  }
  if (b.fee) out.push(`Currency exchange fee: ${plain(b.fee, trip.home)}`)
  for (const p of paymentsOf(splits, trip.id).reverse()) {
    if (p.personId !== id) continue
    const h = paymentHome(p, trip.home)
    out.push(`${day(p.date)}, you paid back: ${plain(cents(p.amount), p.currency)}${p.currency === trip.home || h === null ? '' : ` = ${plain(h, trip.home)}`}`)
  }
  return out
}

export function requestMessage(splits: Splits, trip: SplitTrip, b: PersonBalance, me?: SplitProfile): { subject: string; text: string } {
  const owes = b.balance > 0
  const lines = [`Hi ${b.person.name},`, '', `Here is your part of ${trip.name}:`, '', ...breakdown(splits, trip, b), '']
  lines.push(owes ? `Total you owe me: ${plain(b.balance, trip.home)}` : b.balance < 0 ? `I owe you ${plain(-b.balance, trip.home)}.` : Object.keys(b.noRate).length ? 'Nothing else is due yet.' : 'All settled, thank you.')
  for (const [c, n] of Object.entries(b.noRate)) lines.push(`Still to be converted: ${plain(n, c)}.`)
  if (owes && me?.payTo) lines.push('', `Please send it by Interac e-Transfer to ${me.payTo}.`)
  lines.push('', 'Thanks,', ...(me?.name ? [me.name] : []))
  return { subject: owes ? `${trip.name}: you owe ${plain(b.balance, trip.home)}` : `${trip.name}: your summary`, text: (me?.name ? lines : lines.slice(0, -2)).join('\n').trim() }
}

/** Opens Messages on an iPhone or Mac with the text filled in. Nothing is sent until you press send there. */
export const smsLink = (to: string, text: string) => `sms:${to.replace(/[^\d+]/g, '')}?&body=${encodeURIComponent(text)}`
/** Opens your own mail app instead, when this app has no mailbox set up. */
export const mailLink = (to: string, subject: string, text: string) => `mailto:${encodeURIComponent(to).replace('%40', '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`
