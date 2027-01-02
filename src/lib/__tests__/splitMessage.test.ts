import { describe, expect, it } from 'vitest'
import { ME, isEmail, isPhone, sanitizeSplits, tripTotals, type SplitExpense, type SplitRec, type Splits, type SplitTrip } from '../split'
import { emailModel, mailLink, plain, requestMessage, smsLink } from '../splitMessage'
import { cleanEmail, emailHtml } from '../splitEmail'

const trip: SplitTrip = { id: 't', kind: 'trip', at: 1, name: 'Road trip', home: 'CAD', createdAt: 1, people: [{ id: 'a', name: 'Ana', email: 'ana@example.com', phone: '+1 (555) 010-0100' }, { id: 'b', name: 'Ben' }] }
const me = { id: 'profile', kind: 'profile' as const, at: 1, name: 'Sam', payTo: 'sam@example.com' }
const base = { kind: 'expense' as const, at: 1, tripId: 't', date: '2026-12-28', category: 'Dining' }
const usd: SplitRec = { ...base, id: '1', description: 'Diner', amount: 30, currency: 'USD', method: 'cash', rate: 1.4, split: { mode: 'equal', among: [ME, 'a', 'b'] } }
const bill: SplitRec = { ...base, id: '2', date: '2026-12-29', description: 'Grill', amount: 46, currency: 'CAD', method: 'card', split: { mode: 'items', tax: 6, items: [{ name: 'Steak', price: 30, who: ['a'] }, { name: 'Nachos', price: 10, who: ['a', ME] }] } }
const S = (...r: SplitRec[]): Splits => Object.fromEntries([trip, ...r].map(x => [x.id, x]))
const who = (s: Splits, id: string, t = trip) => tripTotals(s, t).people.find(p => p.person.id === id)!

describe('trips saved with the old exchange fee', () => {
  it('no longer charge it, and lose it when saved', () => {
    const old = { ...trip, fxFee: 2 } as SplitTrip, s = { ...S(usd, bill), t: old }
    expect(who(s, 'a', old).balance).toBe(1400 + 4025)
    expect(sanitizeSplits({ t: old }, {}).splits.t).toEqual(trip)
  })
})

describe('the request a friend gets', () => {
  it('has every line, the total and where to send it', () => {
    const s = S(usd, bill), m = requestMessage(s, trip, who(s, 'a'), me)
    expect(m.subject).toBe('Road trip: you owe CA$54.25')
    expect(m.text).toBe(`Hi Ana,

Here is your part of Road trip:

Dec 28, Diner: US$10.00 = CA$14.00
Dec 29, Grill:
  Steak: CA$30.00 before tax, CA$4.50 tax, CA$34.50 after tax
  Nachos (your part, shared by 2): CA$5.00 before tax, CA$0.75 tax, CA$5.75 after tax
  Your total: CA$40.25

Total you owe me: CA$54.25

Please send it by Interac e-Transfer to sam@example.com.

Thanks,
Sam`)
  })
  it('keeps the tip or discount apart from the after-tax price', () => {
    const line = (extra: number, amount: number) => { const s = S({ ...bill, amount, split: { ...(bill as SplitExpense).split, extra } } as SplitRec); return requestMessage(s, trip, who(s, 'a'), me).text }
    expect(line(8, 54)).toContain('Steak: CA$30.00 before tax, CA$4.50 tax, CA$34.50 after tax, plus CA$6.00 tip and fees = CA$40.50')
    expect(line(-4, 42)).toContain('Steak: CA$30.00 before tax, CA$4.50 tax, CA$34.50 after tax, minus CA$3.00 discount = CA$31.50')
  })
  it('never shows what other friends owe, and asks for nothing when settled', () => {
    const s = S(bill), m = requestMessage(s, trip, who(s, 'b'), me)
    expect(m.text).not.toMatch(/Ana|Steak|e-Transfer/)
    expect(m.text).toContain('All settled')
  })
  it('makes links that keep the whole text', () => {
    const t = 'Hi & bye\nCA$5 = 100%?'
    expect(smsLink('+1 (555) 010-0100', t)).toBe(`sms:+15550100100?&body=${encodeURIComponent(t)}`)
    expect(new URL(mailLink('ana@example.com', 'a&b', t)).searchParams.get('body')).toBe(t)
    expect(plain(500, 'USD') + plain(500, 'CAD')).toBe('US$5.00CA$5.00')
  })
  it('contacts and the profile survive saving, bad ones are dropped', () => {
    const t = { ...trip, asked: { a: { at: 5, via: 'email' as const, amount: 5425 } } }
    expect(sanitizeSplits({ t, profile: me }, {}).splits).toEqual({ t, profile: me })
    expect(sanitizeSplits({ t: { ...trip, people: [{ id: 'a', name: 'Ana', email: 'x@y.com, z@y.com', phone: 'call me' }] } }, {}).splits.t).toMatchObject({ people: [{ id: 'a', name: 'Ana' }] })
    expect([isEmail('a@b.ca'), isEmail('a@b'), isEmail('a@b.ca\nBcc: c@d.ca'), isPhone('5550100'), isPhone('abc')]).toEqual([true, false, false, true, false])
  })
})

describe('the designed email', () => {
  const s = S(usd, bill), model = emailModel(s, trip, who(s, 'a'), me, 'Thanks for <b>driving</b>')
  it('says the same as the message', () => {
    const html = emailHtml(model)
    for (const x of ['CA$54.25', 'sam@example.com', 'Diner', 'US$10.00', 'CA$14.00', 'Steak', 'CA$30.00 before tax', 'CA$4.50 tax', 'shared by 2']) expect(html).toContain(x)
    expect(html).toContain('&lt;b&gt;driving')
    expect(html).not.toMatch(/<b>|<script|Ben|cash|card|fee|exchange/i)
    expect(cleanEmail(JSON.parse(JSON.stringify(model)))).toEqual(model)
    expect(cleanEmail({ ...model, lines: 'x' })).toBeNull()
  })
  it('lists what they paid for me, and still adds up', () => {
    const more = S(usd, bill, { ...usd, id: 'r', description: 'Tolls', amount: 5, paidBy: 'a', forMe: 5, split: { mode: 'equal', among: [ME] } } as SplitRec), b = who(more, 'a'), m = emailModel(more, trip, b, me)
    expect(m.total).toBe('CA$47.25')   // 54.25 less US$5.00 at 1.4
    expect(m.paid).toEqual([{ label: 'You paid for me: Tolls, Dec 28', amount: '-CA$7.00' }])
    expect(requestMessage(more, trip, b, me).text).toContain('Dec 28, you paid for me, Tolls: US$5.00 = CA$7.00')
    expect(emailModel(more, trip, who(more, 'b'), me).paid).toBeUndefined()
  })
  it('leaves out records of what friends paid and what was only mine', () => {
    const more = S(usd, bill, { ...usd, id: 'r', description: 'Ana paid tolls', paidBy: 'a', split: { mode: 'equal', among: ['a'] } } as SplitRec, { ...usd, id: 'm', description: 'My souvenir', split: { mode: 'equal', among: [ME] } } as SplitRec)
    expect(who(more, 'a').balance).toBe(who(s, 'a').balance)
    expect(emailModel(more, trip, who(more, 'a'), me, 'Thanks for <b>driving</b>')).toEqual(model)
    expect(requestMessage(more, trip, who(more, 'a'), me).text).not.toMatch(/tolls|souvenir/)
  })
})
