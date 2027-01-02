import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Camera, ChatCircle, Copy, HandCoins, PaperPlaneTilt, PencilSimple, Plus, Trash, UsersThree, X } from '@phosphor-icons/react'
import {
  ME, PROFILE, billKey, cents, expensesOf, groupsOf, homeShares, homeTotal, isEmail, isPhone, itemBill, nativeShares, newId, paymentHome, paymentsOf, personInUse, personRate, profileOf, sharers, tripIds, tripTotals, tripsOf,
  type Asked, type Incoming, type ItemBill, type Method, type PersonBalance, type RateFrom, type SplitExpense, type SplitGroup, type SplitItem, type SplitPerson, type SplitProfile, type SplitPayment, type SplitRec, type SplitRule, type SplitTrip, type Splits, type TripTotals,
} from './lib/split'
import { CURRENCIES, money } from './lib/store'
import { CATEGORIES } from './lib/categorize'
import { isTransfer } from './lib/analytics'
import { bank, invest } from './lib/bank'
import { billedTo, emailModel, mailLink, requestMessage, smsLink } from './lib/splitMessage'
import { emailHtml } from './lib/splitEmail'
import { billImage, prepare, scanBill, uploadMissingBillImages, type Bill } from './lib/bills'
import { isPrivate } from './lib/privacy'
import type { Txn } from './lib/types'
import './split.css'

type Save = (put: SplitRec[], del: string[]) => void

// en-CA and en-US both print a bare "$", which would make "US$40 → CA$57" unreadable
const marked = (s: string, c: string) => (['CAD', 'USD', 'AUD', 'SGD'].includes(c) ? s.replace(/(?<![A-Z])\$/, () => `${c.slice(0, 2)}$`) : s)
const show = (n: number, c: string) => marked(money(c).full(n / 100), c)
const shortDay = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const fmtDate = (d: string) => { const x = new Date(d + 'T00:00:00'); return isNaN(+x) ? d : x.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(x.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) }) }
const validDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today()
const parse = (s: string) => { const n = Number(s.replace(/,/g, '')); return s.trim() && Number.isFinite(n) ? Math.round(n * 100) / 100 : 0 }
const parseRate = (s: string) => { const n = Number(s.replace(/,/g, '.')); return Number.isFinite(n) && n > 0 ? n : 0 }
const shortRate = (r: number) => String(+r.toFixed(4))
const okAmount = (n: number) => n > 0 && n < 1e9
const RATE_LABEL: Record<RateFrom, string> = { home: '', charged: 'card charged', own: 'your rate', cash: 'cash rate', reference: 'ECB rate for the day' }

/** The reference rate for one currency and day. Answers for an earlier currency or date are ignored. */
function useRate(from: string, to: string, date: string, on: boolean) {
  const key = on && from !== to && validDate(date) ? `${from}|${date}` : ''
  const [got, setGot] = useState<{ key: string; rate?: number; date?: string }>()
  useEffect(() => {
    if (!key) return
    let live = true
    invest.fx(from, to, date)
      .then(x => { if (live) setGot({ key, rate: x.rate, date: x.date }) })
      .catch(() => { if (live) setGot({ key }) })
    return () => { live = false }
  }, [key, from, to, date])
  const now = key && got?.key === key ? got : undefined
  return { rate: now?.rate, date: now?.date, loading: !!key && !now, failed: !!now && !now.rate }
}

/** What the transaction picker says about the banks behind it, and how to ask them for anything new. */
export interface BankFeed { items: { name: string; newest?: string | null }[]; busy: boolean; check: () => void }

export default function Split({ splits, arrived, txns, bills, feed, home, apiKey, onSave, prefillTxn, openExpense, onTaken, say }: {
  splits: Splits; arrived: Incoming[]; txns: Txn[]; bills: Record<string, Bill>; feed: BankFeed; home: string; apiKey: string; onSave: Save; prefillTxn?: Txn; openExpense?: string; onTaken: () => void; say: (m: string) => void
}) {
  const asked = openExpense ? splits[openExpense] : undefined
  const [tripId, setTripId] = useState(asked?.kind === 'expense' ? asked.tripId : '')
  const [open, setOpen] = useState<Open | null>(() => (asked?.kind === 'expense' ? { kind: 'expense', edit: asked } : prefillTxn ? { kind: 'expense', txn: prefillTxn } : null))
  useEffect(onTaken, []) // eslint-disable-line react-hooks/exhaustive-deps
  const trips = tripsOf(splits)
  const trip = trips.find(t => t.id === tripId) ?? trips[0]
  const close = () => setOpen(null)
  const made = (id: string) => { setTripId(id); if (open?.kind === 'new-trip') close() }
  const profile = profileOf(splits)
  const profileButton = <button type="button" className="btn" onClick={() => setOpen({ kind: 'profile' })}><HandCoins size={15} /> How friends pay you</button>
  const groupsButton = <button type="button" className="btn" onClick={() => setOpen({ kind: 'groups' })}><UsersThree size={15} /> My groups</button>
  const totals = trip && tripTotals(splits, trip)

  return (
    <div className="split">
      <div className="page-head"><div className="ph-copy"><h1>Split</h1><p>Share what you paid for, and see who owes you.</p></div></div>
      <div className="grid">
        {!trip || !totals ? (
          <div className="card c8">
            <h3>Start a trip</h3>
            <div className="sub">Add what you paid for, card or cash, divide it with your friends, and see what each one owes you.{open?.kind === 'expense' && ' Your transaction opens once the trip is made.'}</div>
            <TripForm splits={splits} home={home} onSave={onSave} onDone={made} />
            <div className="sp-groups chips-row">{groupsButton}{profileButton}</div>
          </div>
        ) : (
          <>
            <div className="card c12">
              <div className="sp-trip">
                {trips.length > 1
                  ? <select aria-label="Trip" value={trip.id} onChange={e => setTripId(e.target.value)}>{trips.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
                  : <h3>{trip.name}</h3>}
                <button className="btn" onClick={() => setOpen({ kind: 'edit-trip' })}><PencilSimple size={15} /> Edit trip</button>
                <button className="btn" onClick={() => setOpen({ kind: 'new-trip' })}><Plus size={15} /> New trip</button>
                {groupsButton}
                {profileButton}
              </div>
              <h2 className="sp-headline">You are owed <span className="num">{show(totals.outstanding, trip.home)}</span></h2>
              {totals.credit > 0 && <p className="muted">You owe {show(totals.credit, trip.home)} back.</p>}
              {totals.needRate.length > 0 && <p className="muted">Not counted yet: {totals.needRate.length} expense{totals.needRate.length === 1 ? '' : 's'} waiting for a rate.</p>}
              <div className="stats">
                <div className="stat"><span>Trip total</span><b className="num">{show(totals.total, trip.home)}</b></div>
                <div className="stat"><span>Your share</span><b className="num">{show(totals.mine, trip.home)}</b></div>
                <div className="stat"><span>Paid back so far</span><b className="num">{show(totals.paid, trip.home)}</b></div>
              </div>
              <div className="chips-row">
                <button className="btn primary" onClick={() => setOpen({ kind: 'expense' })}><Plus size={16} /> Add expense</button>
                <button className="btn" onClick={() => setOpen({ kind: 'expense', scan: true })}><Camera size={16} /> Scan a bill</button>
                <button className="btn" onClick={() => setOpen({ kind: 'repay' })}><HandCoins size={16} /> Record repayment</button>
              </div>
            </div>

            {[...new Set(arrived.filter(a => a.payment.tripId === trip.id).map(a => a.payment.id))].map(id => {
              const could = arrived.filter(a => a.payment.tripId === trip.id && a.payment.id === id), { payment: p, sender, named } = could[0]
              const who = nameOf(trip, p.personId), record = (x: SplitPayment) => { onSave([x], []); say(`Repayment from ${nameOf(trip, x.personId)} recorded`) }
              return (
                <div className="card c12" key={id} role="status">
                  <h3>{could.length > 1 ? 'Who paid you back?' : `Did ${who} pay you back?`}</h3>
                  <p className="muted">{show(cents(p.amount), p.currency)} came in by e-Transfer on {fmtDate(p.date)}{sender && ` from ${sender}`}. {could.length > 1 ? 'It could be from more than one friend.' : named ? `${who} owes a different amount, so check it is for this trip.` : `It is exactly what ${who} owes.`}</p>
                  <div className="chips-row">
                    {could.length > 1 ? could.map(a => <button className="btn" key={a.payment.personId} onClick={() => record(a.payment)}>{nameOf(trip, a.payment.personId)}</button>) : <button className="btn primary" onClick={() => record(p)}>Yes, record it</button>}
                    <button className="btn" onClick={() => onSave([], [id])}>Not a repayment</button>
                  </div>
                </div>
              )
            })}
            {totals.people.map(b => <Friend key={b.person.id} b={b} trip={trip} splits={splits} say={say} onRepay={() => setOpen({ kind: 'repay', personId: b.person.id })} onAsk={() => setOpen({ kind: 'ask', personId: b.person.id })} />)}

            <Expenses splits={splits} trip={trip} totals={totals} onEdit={edit => setOpen({ kind: 'expense', edit })} onDelete={id => { onSave([], [id]); say('Expense deleted') }} />
            <Repayments splits={splits} trip={trip} onEdit={edit => setOpen({ kind: 'repay', edit })} onDelete={id => { onSave([], [id]); say('Repayment deleted') }} />
          </>
        )}
      </div>

      {open?.kind === 'profile' && (
        <Drawer title="How friends pay you" onClose={close}><ProfileForm profile={profile} onSave={onSave} onDone={() => { say('Saved'); close() }} /></Drawer>
      )}
      {trip && totals && open?.kind === 'ask' && totals.people.filter(b => b.person.id === open.personId).map(b => (
        <Drawer key={b.person.id} title={`Ask ${b.person.name} to pay`} sub={trip.name} onClose={close}>
          <AskForm trip={trip} splits={splits} bills={bills} b={b} onSave={onSave} />
        </Drawer>
      ))}
      {open?.kind === 'groups' && (
        <Drawer title="My groups" onClose={close}><Groups splits={splits} onSave={onSave} /></Drawer>
      )}
      {open?.kind === 'new-trip' && (
        <Drawer title="New trip" onClose={close}><TripForm splits={splits} home={home} onSave={onSave} onDone={made} /></Drawer>
      )}
      {trip && totals && open?.kind === 'edit-trip' && (
        <Drawer title="Edit trip" onClose={close}><TripForm trip={trip} splits={splits} home={home} onSave={onSave} onDone={close} /></Drawer>
      )}
      {trip && open?.kind === 'expense' && (
        <Drawer title={open.edit ? 'Edit expense' : 'Add expense'} sub={trip.name} onClose={close}>
          <ExpenseForm key={open.edit?.id ?? 'new'} trip={trip} splits={splits} txns={txns} feed={feed} edit={open.edit} txn={open.txn} scan={open.scan} apiKey={apiKey} onSave={onSave} onDone={close} say={say} />
        </Drawer>
      )}
      {trip && totals && open?.kind === 'repay' && (
        <Drawer title={open.edit ? 'Edit repayment' : 'Record repayment'} sub={trip.name} onClose={close}>
          <RepayForm trip={trip} totals={totals} splits={splits} txns={txns} edit={open.edit} personId={open.personId} onSave={onSave} onDone={close} say={say} />
        </Drawer>
      )}
    </div>
  )
}

type Open =
  | { kind: 'expense'; edit?: SplitExpense; txn?: Txn; scan?: boolean }
  | { kind: 'repay'; personId?: string; edit?: SplitPayment }
  | { kind: 'new-trip' } | { kind: 'edit-trip' } | { kind: 'groups' } | { kind: 'profile' } | { kind: 'ask'; personId: string }

/** Side panel, on the body so no card can trap it. Keeps focus inside and hands it back on close. */
function Drawer({ title, sub, onClose, children }: { title: string; sub?: string; onClose: () => void; children: React.ReactNode }) {
  const box = useRef<HTMLElement>(null)
  const closeRef = useRef(onClose)
  useEffect(() => { closeRef.current = onClose })
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const all = () => [...box.current!.querySelectorAll<HTMLElement>('button, input, select, textarea')].filter(el => !(el as HTMLButtonElement).disabled && el.getClientRects().length)
    ;(box.current!.querySelector<HTMLElement>('.acc-body input, .acc-body select') ?? all()[0])?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return closeRef.current()
      if (e.key !== 'Tab') return
      const list = all(), first = list[0], last = list[list.length - 1], at = document.activeElement
      const outside = !box.current!.contains(at)
      if (e.shiftKey ? at === first || outside : at === last || outside) { e.preventDefault(); (e.shiftKey ? last : first)?.focus() }
    }
    addEventListener('keydown', onKey)
    return () => { removeEventListener('keydown', onKey); opener?.focus() }
  }, [])
  return createPortal(
    <div className="split">
      <div className="scrim" onClick={onClose} />
      <aside ref={box} className="drawer" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <div className="spark"><UsersThree size={16} /></div>
          <div className="grow"><b>{title}</b>{sub && <div className="muted small">{sub}</div>}</div>
          <button type="button" className="icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </header>
        <div className="acc-body">{children}</div>
      </aside>
    </div>,
    document.body,
  )
}

const blankPerson = (): SplitPerson => ({ id: `person-${Math.random().toString(36).slice(2, 10)}`, name: '' })
const contact = (email = '', phone = '') => ({ ...(email.trim() ? { email: email.trim() } : {}), ...(phone.trim() ? { phone: phone.trim() } : {}) })
const namedPeople = (rows: SplitPerson[]): SplitPerson[] => rows.map(r => ({ id: r.id, name: r.name.trim(), ...contact(r.email, r.phone) })).filter(r => r.name)
const BAD_EMAIL = 'That email address does not look right.'
const BAD_PHONE = 'That phone number does not look right. Use digits, with + for the country code.'
function contactError(people: SplitPerson[]) {
  for (const p of people) {
    if (p.email && !isEmail(p.email)) return `${p.name}: ${BAD_EMAIL}`
    if (p.phone && !isPhone(p.phone)) return `${p.name}: ${BAD_PHONE}`
  }
  return ''
}
const repeated = (people: SplitPerson[]) => new Set(['me', ...people.map(p => p.name.toLowerCase())]).size < people.length + 1

function PeopleFields({ legend, rows, setRows, onRemove }: { legend: string; rows: SplitPerson[]; setRows: React.Dispatch<React.SetStateAction<SplitPerson[]>>; onRemove: (id: string) => void }) {
  const [shown, setShown] = useState<string[]>([])
  const set = (id: string, patch: Partial<SplitPerson>) => setRows(x => x.map(p => (p.id === id ? { ...p, ...patch } : p)))
  return (
    <fieldset>
      <legend>{legend}</legend>
      {rows.map((r, i) => {
        const who = r.name.trim() || `friend ${i + 1}`, more = !!(r.email || r.phone) || shown.includes(r.id)
        return (
          <div className="sp-friend-row" key={r.id} role="group" aria-label={`Friend ${i + 1}`}>
            <span className="muted small" aria-hidden="true">Friend {i + 1}</span>
            <div className="sp-person">
              <input type="text" autoComplete="off" aria-label={`Friend ${i + 1} name`} placeholder={['Ana', 'Ben', 'Cal'][i] ?? 'Name'} maxLength={60} value={r.name} onChange={e => set(r.id, { name: e.target.value })} />
              <button type="button" className="icon" aria-label={`Remove ${who}`} onClick={() => onRemove(r.id)}><X size={14} /></button>
            </div>
            {more ? (
              <div className="add-grid">
                <label>Email<input type="email" autoComplete="off" aria-label={`Email of ${who}`} maxLength={254} value={r.email ?? ''} onChange={e => { setShown(x => [...x, r.id]); set(r.id, { email: e.target.value }) }} /></label>
                <label>Phone<input type="tel" autoComplete="off" aria-label={`Phone of ${who}`} maxLength={30} value={r.phone ?? ''} onChange={e => { setShown(x => [...x, r.id]); set(r.id, { phone: e.target.value }) }} /></label>
              </div>
            ) : <button type="button" className="sp-link" onClick={() => setShown(x => [...x, r.id])}>Add email or phone<span className="sr-only"> for {who}</span></button>}
          </div>
        )
      })}
      {rows.length < 50 && <button type="button" className="btn" onClick={() => setRows(x => [...x, blankPerson()])}><Plus size={15} /> Add friend</button>}
    </fieldset>
  )
}

function TripForm({ trip, splits, home, onSave, onDone }: { trip?: SplitTrip; splits: Splits; home: string; onSave: Save; onDone: (id: string) => void }) {
  const [name, setName] = useState(trip?.name ?? '')
  const [rows, setRows] = useState<SplitPerson[]>(() => (trip ? trip.people.map(p => ({ ...p })) : [blankPerson(), blankPerson(), blankPerson()]))
  const [from, setFrom] = useState('')
  const [keep, setKeep] = useState(false)
  const [groupName, setGroupName] = useState('')
  const [err, setErr] = useState('')
  const groups = groupsOf(splits)
  const used = (id: string) => !!trip && personInUse(splits, trip.id, id)
  const refuse = (id: string) => setErr(`${trip?.people.find(p => p.id === id)?.name} is part of an expense or repayment, so they cannot be removed. Change or delete those first.`)
  const remove = (id: string) => { if (used(id)) return refuse(id); setErr(''); setRows(x => x.filter(p => p.id !== id)) }
  // people keep their ids, so the same friend is recognised from one trip to the next
  const pickGroup = (id: string) => {
    const people = groups.find(g => g.id === id)?.people.map(p => ({ ...p })) ?? []
    setErr('')
    if (trip) return setRows(x => { const have = x.filter(p => p.name.trim() || trip.people.some(t => t.id === p.id)); return [...have, ...people.filter(p => !have.some(h => h.id === p.id))] })
    setFrom(id)
    setRows(people.length ? people : [blankPerson(), blankPerson(), blankPerson()])
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return setErr('Give the trip a name.')
    const people = namedPeople(rows)
    if (!people.length) return setErr('Add at least one friend.')
    if (repeated(people)) return setErr('Each name can only be used once, and "Me" is you.')
    const gone = trip?.people.find(p => used(p.id) && !people.some(x => x.id === p.id))
    if (gone) return refuse(gone.id)
    const bad = contactError(people)
    if (bad) return setErr(bad)
    if (keep && !groupName.trim()) return setErr('Give the group a name.')
    const rec: SplitTrip = { ...(trip ?? { id: newId('trip'), kind: 'trip', at: 0, home, createdAt: Date.now() }), name: name.trim(), people }
    onSave(keep ? [rec, { id: newId('group'), kind: 'group', at: 0, name: groupName.trim(), people }] : [rec], [])
    onDone(rec.id)
  }

  return (
    <form className="sp-form" onSubmit={submit} noValidate>
      <div className="add-grid">
        <label className="wide">Trip name<input type="text" autoComplete="off" placeholder="Road trip" maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
        {groups.length > 0 && <label className="wide">{trip ? 'Add people from a group' : 'Start from a group'}<select value={trip ? '' : from} onChange={e => pickGroup(e.target.value)}>
          <option value="">{trip ? 'Choose a group' : 'No group, type the names'}</option>
          {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select></label>}
      </div>
      <PeopleFields legend="Friends" rows={rows} setRows={setRows} onRemove={remove} />
      {!trip && <>
        <label className="sp-check"><input type="checkbox" checked={keep} onChange={e => setKeep(e.target.checked)} /> Save these people as a group</label>
        {keep && <div className="add-grid"><label className="wide">Group name<input type="text" autoComplete="off" maxLength={80} value={groupName} onChange={e => setGroupName(e.target.value)} /></label></div>}
      </>}
      <p className="muted small">Friends pay you back in {trip?.home ?? home}.</p>
      {err && <p className="act-err" role="alert">{err}</p>}
      <div className="chips-row">
        <button className="btn primary" type="submit">{trip ? 'Save trip' : 'Create trip'}</button>
        {trip && <button type="button" className="btn" onClick={() => {
          if (!confirm(`Delete "${trip.name}" with all its expenses and repayments?`)) return
          for (const x of expensesOf(splits, trip.id)) if (x.hasImage) billImage.del(billKey(x.id))
          onSave([], tripIds(splits, trip.id)); onDone('')
        }}><Trash size={15} /> Delete trip</button>}
      </div>
    </form>
  )
}

function Groups({ splits, onSave }: { splits: Splits; onSave: Save }) {
  const [editing, setEditing] = useState<SplitGroup | 'new' | null>(null)
  const groups = groupsOf(splits)
  if (editing) return <GroupForm group={editing === 'new' ? undefined : editing} onSave={onSave} onDone={() => setEditing(null)} />
  return (
    <>
      <p className="muted">Changing or deleting a group never changes your trips.</p>
      {!groups.length && <p className="muted">No groups yet.</p>}
      <ul className="sp-list">
        {groups.map(g => (
          <li key={g.id} className="sp-group">
            <div className="sp-what"><b>{g.name}</b><span className="muted tiny">{g.people.map(p => p.name).join(', ')}</span></div>
            <div className="sp-acts">
              <button type="button" className="icon" aria-label={`Edit ${g.name}`} title="Edit" onClick={() => setEditing(g)}><PencilSimple size={16} /></button>
              <button type="button" className="icon" aria-label={`Delete ${g.name}`} title="Delete" onClick={() => { if (confirm(`Delete the group "${g.name}"?`)) onSave([], [g.id]) }}><Trash size={16} /></button>
            </div>
          </li>
        ))}
      </ul>
      <button type="button" className="btn primary" onClick={() => setEditing('new')}><Plus size={15} /> New group</button>
    </>
  )
}

function GroupForm({ group, onSave, onDone }: { group?: SplitGroup; onSave: Save; onDone: () => void }) {
  const [name, setName] = useState(group?.name ?? '')
  const [rows, setRows] = useState<SplitPerson[]>(() => (group ? group.people.map(p => ({ ...p })) : [blankPerson(), blankPerson(), blankPerson()]))
  const [err, setErr] = useState('')
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const people = namedPeople(rows)
    if (!name.trim()) return setErr('Give the group a name.')
    if (!people.length) return setErr('Add at least one friend.')
    if (repeated(people)) return setErr('Each name can only be used once, and "Me" is you.')
    const bad = contactError(people)
    if (bad) return setErr(bad)
    onSave([{ id: group?.id ?? newId('group'), kind: 'group', at: 0, name: name.trim(), people }], [])
    onDone()
  }
  return (
    <form className="sp-form" onSubmit={submit} noValidate>
      <div className="add-grid"><label className="wide">Group name<input type="text" autoFocus autoComplete="off" maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label></div>
      <PeopleFields legend="People" rows={rows} setRows={setRows} onRemove={id => setRows(x => x.filter(p => p.id !== id))} />
      {err && <p className="act-err" role="alert">{err}</p>}
      <div className="chips-row">
        <button className="btn primary" type="submit">Save group</button>
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
      </div>
    </form>
  )
}

function ProfileForm({ profile, onSave, onDone }: { profile?: SplitProfile; onSave: Save; onDone: () => void }) {
  const [name, setName] = useState(profile?.name ?? '')
  const [payTo, setPayTo] = useState(profile?.payTo ?? '')
  const [err, setErr] = useState('')
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return setErr('Add the name to sign with.')
    if (!isEmail(payTo.trim())) return setErr(BAD_EMAIL)
    onSave([{ id: PROFILE, kind: 'profile', at: 0, name: name.trim(), payTo: payTo.trim() }], [])
    onDone()
  }
  return (
    <form className="sp-form" onSubmit={submit} noValidate>
      <div className="add-grid">
        <label className="wide">Your name<input type="text" autoComplete="name" maxLength={60} value={name} onChange={e => setName(e.target.value)} /></label>
        <label className="wide">Email for Interac e-Transfers<input type="email" autoComplete="email" maxLength={254} value={payTo} onChange={e => setPayTo(e.target.value)} /></label>
      </div>
      <p className="muted small">Requests are signed with this name and ask for the money at this address.</p>
      {err && <p className="act-err" role="alert">{err}</p>}
      <div className="add-actions"><button className="btn primary" type="submit">Save</button></div>
    </form>
  )
}

/** The request one friend gets: see it as they will, then send it yourself. */
function AskForm({ trip, splits, bills, b, onSave }: { trip: SplitTrip; splits: Splits; bills: Record<string, Bill>; b: PersonBalance; onSave: Save }) {
  const profile = profileOf(splits)
  const id = b.person.id
  const [via, setVia] = useState<'email' | 'message'>(b.person.phone && !b.person.email ? 'message' : 'email')
  const [subjectEdit, setSubject] = useState<string | null>(null)   // null: follow the figures
  const [textEdit, setText] = useState<string | null>(null)
  const [personal, setPersonal] = useState('')
  const [without, setWithout] = useState<string[]>([])   // receipts left out
  const [photos, setPhotos] = useState<Record<string, { url?: string }>>({})
  const [email, setEmail] = useState(b.person.email ?? '')
  const [phone, setPhone] = useState(b.person.phone ?? '')
  const [reveal, setReveal] = useState(false)
  const [ready, setReady] = useState<boolean | null>(null)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState('')
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const busy = useRef(false)
  const latest = useRef(trip)
  useEffect(() => { latest.current = trip })
  useEffect(() => {
    let live = true
    bank.splitEmailReady().then(r => { if (live) setReady(r.configured) }).catch(() => { if (live) setReady(false) })
    return () => { live = false }
  }, [])

  // receipts of what this friend shares: added here, or to the bank transaction itself
  const receipts = billedTo(splits, trip.id, id).flatMap(e => (e.hasImage ? [{ id: billKey(e.id), title: e.description }] : e.txnId && bills[e.txnId]?.hasImage ? [{ id: e.txnId, title: e.description }] : []))
  const wanted = receipts.map(r => r.id).join('\n')
  useEffect(() => {
    let live = true
    const urls: string[] = []
    for (const key of wanted ? wanted.split('\n') : []) billImage.get(key).then(blob => {
      if (!live) return
      const url = blob && /^image\/(jpeg|png|gif)$/.test(blob.type) ? URL.createObjectURL(blob) : undefined
      if (url) urls.push(url)
      setPhotos(x => ({ ...x, [key]: { url } }))
    })
    return () => { live = false; urls.forEach(u => URL.revokeObjectURL(u)) }
  }, [wanted])

  if (!profile?.payTo) return <><div className="acc-note">First, how should friends pay you?</div><ProfileForm profile={profile} onSave={onSave} onDone={() => {}} /></>

  const msg = requestMessage(splits, trip, b, profile, personal)
  const subject = subjectEdit ?? msg.subject, text = textEdit ?? msg.text
  const chosen = receipts.filter(r => !without.includes(r.id))
  const model = emailModel(splits, trip, b, profile, personal)
  const to = email.trim(), tel = phone.trim()
  const hidden = isPrivate() && !reveal
  const key = JSON.stringify([to, subject, model, chosen])

  // keeps a changed address on the friend, and remembers when they were last asked
  const keepContact = (by?: Asked['via']) => {
    const t = latest.current, p = t.people.find(x => x.id === id)
    if (!p) return
    const e = !to || isEmail(to) ? to : p.email, n = !tel || isPhone(tel) ? tel : p.phone
    const next = { id: p.id, name: p.name, ...contact(e, n) }
    if (!by && next.email === p.email && next.phone === p.phone) return
    const rec: SplitTrip = { ...t, people: t.people.map(x => (x.id === id ? next : x)), ...(by ? { asked: { ...t.asked, [id]: { at: Date.now(), via: by, amount: b.balance } } } : {}) }
    latest.current = rec
    onSave([rec], [])
  }

  const send = async () => {
    if (busy.current) return
    setNote('')
    if (!isEmail(to)) return setErr(BAD_EMAIL)
    if (!subject.trim()) return setErr('Add a subject.')
    setErr(''); busy.current = true; setSending(true)
    try {
      // a photo that so far only exists in this browser has to reach the server first
      if (chosen.length) await uploadMissingBillImages(Object.fromEntries(chosen.map(r => [r.id, { hasImage: true } as Bill])))
      await bank.splitEmail({ to, subject, text: msg.text, email: model, receipts: chosen, replyTo: profile.payTo, fromName: profile.name })
      setSent(key); setNote(`Email sent to ${to}${chosen.length ? ` with ${chosen.length} receipt${chosen.length === 1 ? '' : 's'}` : ''}.`)
      keepContact('email')
    } catch (e) { setErr((e as Error).message) } finally { busy.current = false; setSending(false) }
  }
  const copy = async () => {
    setNote(''); setErr('')
    try { await navigator.clipboard.writeText(text); setNote('Message copied.') }
    catch { setErr(hidden ? 'Could not copy. Tap Show message and copy it yourself.' : 'Could not copy. Select the message and copy it yourself.') }
  }

  return (
    <div className="sp-form">
      <Seg label="Send by" value={via} onChange={v => { setVia(v); setNote(''); setErr('') }} options={[['email', 'Email'], ['message', 'Message']]} />
      {Object.keys(b.noRate).length > 0 && <div className="acc-note" role="status">Some of {b.person.name}&rsquo;s expenses have no exchange rate yet, so they are not in this total. Add the rates before you send.</div>}
      <div className="add-grid">
        {via === 'email'
          ? <label className="wide">{b.person.name}&rsquo;s email<input type="email" autoComplete="off" maxLength={254} value={email} onChange={e => setEmail(e.target.value)} onBlur={() => keepContact()} /></label>
          : <label className="wide">{b.person.name}&rsquo;s phone<input type="tel" autoComplete="off" maxLength={30} value={phone} onChange={e => setPhone(e.target.value)} onBlur={() => keepContact()} /></label>}
        {via === 'email' && !hidden && <label className="wide">Subject<input type="text" maxLength={200} value={subject} onChange={e => setSubject(e.target.value)} /></label>}
        {(via === 'email' || textEdit === null) && <label className="wide">Personal note (optional)<textarea rows={2} maxLength={2000} value={personal} onChange={e => setPersonal(e.target.value)} /></label>}
      </div>
      {via === 'email' && to && !isEmail(to) && <p className="act-err" role="alert">{BAD_EMAIL}</p>}
      {via === 'message' && tel && !isPhone(tel) && <p className="act-err" role="alert">{BAD_PHONE}</p>}

      {via === 'email' && ready !== false && receipts.length > 0 && <fieldset>
        <legend>Receipts to attach</legend>
        {receipts.map(r => <label className="sp-check" key={r.id}><input type="checkbox" checked={!without.includes(r.id)} onChange={e => setWithout(x => (e.target.checked ? x.filter(y => y !== r.id) : [...x, r.id]))} /><span className="grow">{r.title}</span></label>)}
        <p className="muted small">A receipt shows everything on it, including what others had.</p>
      </fieldset>}

      {hidden ? <button type="button" className="btn" onClick={() => setReveal(true)}>Show message</button>
        : via === 'email' && ready !== false
          ? <iframe className="sp-preview" title="Email preview" sandbox="allow-same-origin" srcDoc={emailHtml(model, chosen.map(r => ({ title: r.title, src: photos[r.id]?.url })))}
              onLoad={e => { const f = e.currentTarget, h = f.contentDocument?.documentElement.scrollHeight; if (h) f.style.height = `${h + 2}px` }} />
          : <div className="add-grid"><label className="wide">Message<textarea className="sp-message" rows={12} value={text} onChange={e => setText(e.target.value)} /></label></div>}

      <div className="sp-send">
        {via === 'email' ? <>
          {ready === false
            ? isEmail(to) ? <a className="btn primary" href={mailLink(to, subject, text)} onClick={() => keepContact()}><PaperPlaneTilt size={16} /> Open in my mail app</a>
              : <button type="button" className="btn primary" disabled><PaperPlaneTilt size={16} /> Open in my mail app</button>
            : <button type="button" className="btn primary" disabled={!ready || sending || !isEmail(to) || sent === key} onClick={send}><PaperPlaneTilt size={16} /> {sending ? 'Sending…' : sent === key ? 'Sent' : isEmail(to) ? `Send to ${to}` : 'Send email'}</button>}
          {ready === false && <p className="muted small">Email is not set up in SpendLens, so your mail app opens with plain text and no receipts.</p>}
        </> : <>
          {isPhone(tel)
            ? <a className="btn primary" href={smsLink(tel, text)} onClick={() => keepContact('message')}><ChatCircle size={16} /> Open in Messages</a>
            : <button type="button" className="btn primary" disabled><ChatCircle size={16} /> Open in Messages</button>}
          <p className="muted small">Opens Messages with the text filled in. You press send. Receipts can only go by email.</p>
          <button type="button" className="btn" onClick={copy}><Copy size={16} /> Copy</button>
        </>}
      </div>
      {note && <p className="muted" role="status">{note}</p>}
      {err && <p className="act-err" role="alert">{err}</p>}
    </div>
  )
}

function Friend({ b, trip, splits, say, onRepay, onAsk }: { b: PersonBalance; trip: SplitTrip; splits: Splits; say: (m: string) => void; onRepay: () => void; onAsk: () => void }) {
  const asked = trip.asked?.[b.person.id]
  const [manual, setManual] = useState('')
  const waiting = Object.entries(b.noRate)
  const copy = async () => {
    const text = requestMessage(splits, trip, b, profileOf(splits)).text
    try { await navigator.clipboard.writeText(text); setManual(''); say(`Summary for ${b.person.name} copied`) }
    catch { setManual(text) }
  }
  return (
    <div className="card c4 sp-friend">
      <h3>{b.person.name}</h3>
      <div className="sp-owes">
        {b.balance > 0 ? <><span className="muted small">Owes you</span><b className="num">{show(b.balance, trip.home)}</b></>
          : b.balance < 0 ? <b>You owe them <span className="num">{show(-b.balance, trip.home)}</span></b>
          : <b>{waiting.length ? 'Waiting for a rate' : 'Settled up'}</b>}
      </div>
      <ul className="sp-parts num">
        {b.parts.map(p => <li key={p.currency + p.method}>{show(p.native, p.currency)} {p.method}{p.currency !== trip.home && <> → {show(p.home, trip.home)}</>}</li>)}
        {b.covered > 0 && <li>Paid for you {show(b.covered, trip.home)}</li>}
        {b.paid > 0 && <li>Paid back {show(b.paid, trip.home)}</li>}
        {waiting.map(([c, n]) => <li key={c} className="sp-wait">{show(n, c)} waiting for a rate</li>)}
      </ul>
      {asked && <p className="muted small">{asked.via === 'email' ? 'Asked by email' : 'Opened in Messages'} on {shortDay(asked.at)}</p>}
      <div className="chips-row">
        {b.balance > 0 && <button className="btn primary" onClick={onAsk} aria-label={`Ask ${b.person.name} to pay`}><PaperPlaneTilt size={15} /> Ask to pay</button>}
        <button className="btn" onClick={onRepay} aria-label={`Record repayment from ${b.person.name}`}><HandCoins size={15} /> Record repayment</button>
        <button className="btn" onClick={copy} aria-label={`Copy summary for ${b.person.name}`}><Copy size={15} /> Copy summary</button>
      </div>
      {manual && isPrivate() && <p className="act-err" role="alert">Could not copy. Show amounts, then try again.</p>}
      {manual && !isPrivate() && <>
        <p className="act-err" role="alert">Could not copy. Select the text below and copy it yourself.</p>
        <textarea className="sp-copy" readOnly rows={8} aria-label={`Summary for ${b.person.name}`} value={manual} onFocus={e => e.currentTarget.select()} />
      </>}
    </div>
  )
}

const nameOf = (trip: SplitTrip, id: string) => (id === ME ? 'Me' : trip.people.find(p => p.id === id)?.name ?? 'Someone removed')

function Expenses({ splits, trip, totals, onEdit, onDelete }: { splits: Splits; trip: SplitTrip; totals: TripTotals; onEdit: (e: SplitExpense) => void; onDelete: (id: string) => void }) {
  const list = expensesOf(splits, trip.id)
  return (
    <div className="card c12">
      <h3>Expenses</h3>
      {!list.length && <p className="muted">Nothing yet. Add the first thing you paid for.</p>}
      <ul className="sp-list">
        {list.map(e => {
          const t = homeTotal(e, trip)
          const among = sharers(e.split)
          const cash = e.method === 'card' && e.cash ? cents(e.cash) : 0, onlyMe = among.length === 1 && among[0] === ME
          const broken = totals.broken.some(x => x.id === e.id), noRate = totals.needRate.some(x => x.id === e.id)
          return (
            <li key={e.id}>
              <div className="sp-what">
                <b>{e.description}</b>
                <span className="muted tiny">{fmtDate(e.date)} · {cash ? `Card, and ${show(cash, e.currency)} in cash` : e.method === 'cash' ? 'Cash' : 'Card'} · {e.category}{e.hasImage && ' · receipt'}</span>
                <span className="muted tiny">{e.paidBy ? `Paid by ${nameOf(trip, e.paidBy)}. ${e.forMe ? `${show(cents(e.forMe), e.currency)} was for you and comes off what they owe.` : 'Only a record, not counted.'}` : onlyMe ? 'Only yours. Not on any request.' : `Split between ${among.map(id => nameOf(trip, id)).join(', ') || 'nobody'}`}</span>
                {e.split.mode === 'items' && <ItemList trip={trip} currency={e.currency} rule={e.split} />}
                {broken && <button className="tag bad" onClick={() => onEdit(e)}>Split does not add up · fix</button>}
                {noRate && <button className="tag warn" onClick={() => onEdit(e)}>Needs a rate · add one</button>}
              </div>
              <div className="sp-amt num">
                <b>{show(cents(e.amount), e.currency)}</b>
                {t && t.from !== 'home' && <span className="muted tiny">{show(t.total, trip.home)} · {RATE_LABEL[t.from]}</span>}
              </div>
              <div className="sp-acts">
                <button className="icon" aria-label={`Edit ${e.description}`} title="Edit" onClick={() => onEdit(e)}><PencilSimple size={16} /></button>
                <button className="icon" aria-label={`Delete ${e.description}`} title="Delete" onClick={() => { if (confirm(`Delete "${e.description}" from this trip?`)) { if (e.hasImage) billImage.del(billKey(e.id)); onDelete(e.id) } }}><Trash size={16} /></button>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function ItemList({ trip, currency, rule }: { trip: SplitTrip; currency: string; rule: ItemsRule }) {
  const bill = itemBill(rule)
  return (
    <details className="sp-details">
      <summary>{rule.items.length} item{rule.items.length === 1 ? '' : 's'} on the bill</summary>
      <ul>
        {bill.items.map(i => (
          <li key={i.index}>
            <b>{i.name}</b>
            <span className="muted tiny">{rule.items[i.index].who.map(id => nameOf(trip, id)).join(', ') || 'nobody'}</span>
            <span className="muted tiny num">{show(i.before, currency)} before tax, {show(i.before + i.tax, currency)} after tax{i.extra ? `, ${show(i.after, currency)} with ${extraName(i.extra)}` : ''}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

const PAY_METHOD: Record<SplitPayment['method'], string> = { etransfer: 'e-Transfer', cash: 'Cash', other: 'Other' }

function Repayments({ splits, trip, onEdit, onDelete }: { splits: Splits; trip: SplitTrip; onEdit: (p: SplitPayment) => void; onDelete: (id: string) => void }) {
  const list = paymentsOf(splits, trip.id)
  if (!list.length) return null
  return (
    <div className="card c12">
      <h3>Repayments</h3>
      <ul className="sp-list">
        {list.map(p => {
          const who = nameOf(trip, p.personId), h = paymentHome(p, trip.home)
          return (
            <li key={p.id}>
              <div className="sp-what">
                <b>{who}</b>
                <span className="muted tiny">{fmtDate(p.date)} · {PAY_METHOD[p.method]}{p.auto ? ' · matched by itself' : p.txnId ? ' · linked to a deposit' : ''}</span>
              </div>
              <div className="sp-amt num">
                <b>{show(cents(p.amount), p.currency)}</b>
                {p.currency !== trip.home && <span className="muted tiny">{h === null ? 'needs a rate' : show(h, trip.home)}</span>}
              </div>
              <div className="sp-acts">
                <button className="icon" aria-label={`Edit repayment from ${who}`} title="Edit" onClick={() => onEdit(p)}><PencilSimple size={16} /></button>
                <button className="icon" aria-label={`Delete repayment from ${who}`} title="Delete" onClick={() => { if (confirm(`Delete this repayment from ${who}?`)) onDelete(p.id) }}><Trash size={16} /></button>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Seg<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => <button type="button" role="radio" key={v} aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  )
}

/** What a split remembers of a transaction, so the debt outlives it. */
const blankFields = (home: string) => ({ amount: '', currency: home, method: 'card' as Method, date: today(), description: '', category: 'Travel' })
const snapshot = (t: Txn, home: string) => ({
  amount: Math.round(Math.abs(t.amount) * 100) / 100, currency: t.currency || home, method: 'card' as Method, date: t.date,
  description: t.description.slice(0, 120), category: isTransfer(t) ? 'Travel' : t.category || 'Other',
})

type ItemsRule = Extract<SplitRule, { mode: 'items' }>
interface Row { key: string; name: string; price: string; qty: number; who: string[]; untaxed: boolean }
interface Draft { rows: Row[]; tax: string; tip: string; discount: string; scanned: number | null }   // scanned: the total printed on the bill, in cents
const rowKey = () => Math.random().toString(36).slice(2, 10)
const money2 = (c: number) => (c / 100).toFixed(2)
const toRow = (i: SplitItem & { qty?: number }): Row => ({ key: rowKey(), name: i.name, price: String(i.price), qty: i.qty ?? 1, who: i.who, untaxed: !!i.untaxed })

const extraName = (n: number) => (n > 0 ? 'tip and fees' : 'discount')

const PROBLEM: Record<NonNullable<ItemBill['problem']>, string> = {
  empty: 'Add at least one item with a price.',
  'no-taxed-item': 'There is tax, but no item has Tax turned on. Turn it on for an item, or set the tax to 0.',
  negative: 'The numbers go below zero. Check the prices, tax and discount.',
}

/** The stored bill photo, or the one just scanned. */
function Photo({ blob }: { blob: Blob }) {
  const [zoom, setZoom] = useState(false)
  const pdf = blob.type === 'application/pdf'
  const attach = useCallback((el: HTMLImageElement | HTMLAnchorElement | null) => {
    if (!el) return
    const url = URL.createObjectURL(blob)
    if (el instanceof HTMLImageElement) el.src = url; else el.href = url
    return () => URL.revokeObjectURL(url)
  }, [blob])
  if (pdf) return <a className="btn" ref={attach} target="_blank" rel="noreferrer">Open the bill PDF</a>
  return <button type="button" className={`bill-img${zoom ? ' zoom' : ''}`} onClick={() => setZoom(z => !z)} title={zoom ? 'Shrink' : 'Enlarge'}><img ref={attach} alt="Bill" /></button>
}

/** A bill line by line: who had what, with each item's tax worked out as you go. */
function BillItems({ trip, everyone, currency, draft, setDraft, bill, shares, target }: {
  trip: SplitTrip; everyone: string[]; currency: string; draft: Draft; setDraft: React.Dispatch<React.SetStateAction<Draft>>
  bill: ItemBill; shares: Record<string, number> | null; target: { cents: number; label: string } | null
}) {
  const setRow = (key: string, patch: Partial<Row>) => setDraft(d => ({ ...d, rows: d.rows.map(r => (r.key === key ? { ...r, ...patch } : r)) }))
  const separate = (row: Row) => setDraft(d => {
    const c = cents(parse(row.price)), each = Math.floor(c / row.qty), extra = c - each * row.qty
    const lines = Array.from({ length: row.qty }, (_, i) => ({ ...row, key: rowKey(), qty: 1, price: money2(each + (i < extra ? 1 : 0)) }))
    return { ...d, rows: d.rows.flatMap(r => (r.key === row.key ? lines : [r])) }
  })
  const waiting = bill.unassigned.length
  const diff = target ? target.cents - bill.after : 0
  const inPrices = !!target && cents(parse(draft.tax)) > 0 && Math.abs(target.cents - bill.before) <= 1
  const addDiff = () => setDraft(d => (diff > 0 ? { ...d, tip: money2(cents(parse(d.tip)) + diff) } : { ...d, discount: money2(cents(parse(d.discount)) - diff) }))
  const field = (k: 'tax' | 'tip' | 'discount', label: string) => <label>{label}<input type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={draft[k]} onChange={e => setDraft(d => ({ ...d, [k]: e.target.value }))} /></label>

  return (
    <>
      <ul className="sp-items">
        {draft.rows.map((r, i) => {
          const line = bill.items[i], name = r.name.trim() || `item ${i + 1}`, missing = bill.unassigned.includes(i)
          return (
            <li key={r.key} className={missing ? 'missing' : ''}>
              <div className="sp-item-top">
                <input type="text" autoComplete="off" aria-label={`Item ${i + 1} name`} placeholder="Item" maxLength={200} value={r.name} onChange={e => setRow(r.key, { name: e.target.value })} />
                <input type="text" inputMode="decimal" autoComplete="off" className="sp-price" aria-label={`Price of ${name}`} placeholder="0.00" value={r.price} onChange={e => setRow(r.key, { price: e.target.value })} />
                <button type="button" className="icon" aria-label={`Remove ${name}`} onClick={() => setDraft(d => ({ ...d, rows: d.rows.filter(x => x.key !== r.key) }))}><X size={14} /></button>
              </div>
              <div className="sp-chips" role="group" aria-label={`Who had ${name}`}>
                {everyone.map(id => {
                  const on = r.who.includes(id)
                  return <button type="button" key={id} className={`sp-chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => setRow(r.key, { who: on ? r.who.filter(x => x !== id) : [...r.who, id] })}>{nameOf(trip, id)}</button>
                })}
              </div>
              <div className="sp-item-tools">
                <label className="sp-check"><input type="checkbox" checked={!r.untaxed} onChange={e => setRow(r.key, { untaxed: !e.target.checked })} /> Tax</label>
                <button type="button" className="btn" onClick={() => setRow(r.key, { who: everyone })}>Everyone shares this</button>
                {r.qty > 1 && <><span className="muted">Qty {r.qty}</span>{Number.isInteger(r.qty) && r.qty <= 100 && <button type="button" className="btn" onClick={() => separate(r)}>Separate</button>}</>}
              </div>
              <p className="muted tiny num">{show(line.before, currency)} before tax + {show(line.tax, currency)} tax = {show(line.before + line.tax, currency)}{line.extra ? `, ${show(line.after, currency)} with ${extraName(line.extra)}` : ''}</p>
              {missing && <p className="sp-wait tiny">Needs a person</p>}
            </li>
          )
        })}
      </ul>
      <div className="chips-row">
        <button type="button" className="btn" onClick={() => setDraft(d => ({ ...d, rows: [...d.rows, { key: rowKey(), name: '', price: '', qty: 1, who: [], untaxed: false }] }))}><Plus size={15} /> Add item</button>
        {waiting > 0 && <button type="button" className="btn" onClick={() => setDraft(d => ({ ...d, rows: d.rows.map(r => (r.who.length ? r : { ...r, who: everyone })) }))}>Assign the rest to everyone</button>}
      </div>
      <div className="add-grid">{field('tax', 'Tax')}{field('tip', 'Tip and fees')}{field('discount', 'Discount')}</div>
      <dl className="sp-totals num">
        <div><dt>Subtotal</dt><dd>{show(bill.before, currency)}</dd></div>
        <div><dt>Tax</dt><dd>{show(bill.tax, currency)}</dd></div>
        <div><dt>Tip and discount</dt><dd>{show(bill.extra, currency)}</dd></div>
        <div className="total"><dt>Total</dt><dd>{show(bill.after, currency)}</dd></div>
      </dl>
      {target && diff !== 0 && bill.before > 0 && <div className="acc-note" role="status">
        {target.label} {show(target.cents, currency)}, which is {show(Math.abs(diff), currency)} {diff > 0 ? 'more' : 'less'} than these items. Check the item prices.
        <div className="chips-row">
          <button type="button" className="btn" onClick={addDiff}>Add the difference as {diff > 0 ? 'tip or fees' : 'a discount'}</button>
          {inPrices && <button type="button" className="btn" onClick={() => setDraft(d => ({ ...d, tax: '0' }))}>Prices seem to include tax: set tax to 0</button>}
        </div>
      </div>}
      {bill.problem && draft.rows.length > 0 && <p className="act-err" role="alert">{PROBLEM[bill.problem]}</p>}
      {waiting > 0 && <p className="sp-wait" role="status">{waiting} item{waiting === 1 ? ' still needs' : 's still need'} a person.</p>}

      {everyone.map(id => {
        const p = bill.people[id]
        if (!p) return null
        return (
          <div className="sp-who" key={id}>
            <b>{nameOf(trip, id)}</b>
            <ul>{p.lines.map(l => <li key={l.index}><span>{l.name.trim() || `Item ${l.index + 1}`}{l.sharedBy > 1 && <small className="muted"> shared by {l.sharedBy}</small>}</span><span className="num">{show(l.before, currency)} + {show(l.tax, currency)} tax</span></li>)}</ul>
            <p className="num">{show(p.before, currency)} before tax + {show(p.tax, currency)} tax{p.extra ? ` ${p.extra > 0 ? '+' : '−'} ${show(Math.abs(p.extra), currency)} ${extraName(p.extra)}` : ''} = <b>{show(p.after, currency)}</b>{currency !== trip.home && shares?.[id] !== undefined && <> · {show(shares[id], trip.home)}</>}</p>
          </div>
        )
      })}
    </>
  )
}

type Kind = 'shared' | 'mine' | 'other'

function ExpenseForm({ trip, splits, txns, feed, edit, txn, scan, apiKey, onSave, onDone, say }: {
  trip: SplitTrip; splits: Splits; txns: Txn[]; feed: BankFeed; edit?: SplitExpense; txn?: Txn; scan?: boolean; apiKey: string; onSave: Save; onDone: () => void; say: (m: string) => void
}) {
  const everyone = [ME, ...trip.people.map(p => p.id)]
  const [source, setSource] = useState<'type' | 'pick'>('type')
  const [linked, setLinked] = useState<Txn[]>(txn ? [txn] : [])
  const [f, setF] = useState(() => edit
    ? { amount: String(edit.amount), currency: edit.currency, method: edit.method, date: edit.date, description: edit.description, category: edit.category }
    : txn ? { ...snapshot(txn, trip.home), amount: String(snapshot(txn, trip.home).amount) }
    : blankFields(trip.home))
  const set = (patch: Partial<typeof f>) => setF(x => ({ ...x, ...patch }))
  const [mode, setMode] = useState<SplitRule['mode']>(edit?.split.mode ?? (scan ? 'items' : 'equal'))
  const [among, setAmong] = useState<string[]>(edit?.split.mode === 'equal' ? edit.split.among.filter(id => everyone.includes(id)) : everyone)
  const [exact, setExact] = useState<Record<string, string>>(edit?.split.mode === 'exact' ? Object.fromEntries(Object.entries(edit.split.amounts).map(([k, v]) => [k, String(v)])) : {})
  const [rateMode, setRateMode] = useState<'auto' | 'own' | 'charged'>(edit?.charged ? 'charged' : edit?.rate ? 'own' : 'auto')
  const [own, setOwn] = useState(edit?.rate ? String(edit.rate) : '')
  const [charged, setCharged] = useState(edit?.charged ? String(edit.charged) : '')
  const [allCash, setAllCash] = useState(false)
  const [kind, setKind] = useState<Kind>(() => (edit?.paidBy ? 'other' : edit && sharers(edit.split).join() === ME ? 'mine' : 'shared'))
  const [payer, setPayer] = useState(edit?.paidBy ?? trip.people[0]?.id ?? '')
  const [both, setBoth] = useState(!!edit?.cash)
  const [cashText, setCashText] = useState(edit?.cash ? String(edit.cash) : '')
  const [matchId, setMatchId] = useState('')
  const [scannedCur, setScannedCur] = useState('')   // the currency printed on a scanned bill
  const [payHint, setPayHint] = useState('')
  const [takeOff, setTakeOff] = useState(!!edit?.forMe)
  const [myPart, setMyPart] = useState(edit?.forMe && edit.forMe !== edit.amount ? String(edit.forMe) : '')   // empty: all of it
  const [countMine, setCountMine] = useState(!edit?.skipMine)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const stored = edit?.split.mode === 'items' ? edit.split : undefined
  const [draftBill, setDraftBill] = useState<Draft>(() => ({
    rows: stored?.items.map(toRow) ?? [], scanned: null, tax: stored?.tax ? String(stored.tax) : '',
    tip: stored?.extra && stored.extra > 0 ? String(stored.extra) : '', discount: stored?.extra && stored.extra < 0 ? String(-stored.extra) : '',
  }))
  const [scanning, setScanning] = useState(false)
  const [scanErr, setScanErr] = useState('')
  const [shot, setShot] = useState<Blob>()         // scanned now, stored only on save
  const [saved, setSaved] = useState<Blob>()       // already stored
  const [noPhoto, setNoPhoto] = useState(false)
  const photo = shot ?? (noPhoto ? undefined : saved)
  const fileRef = useRef<HTMLInputElement>(null)
  const scans = useRef(0)
  const readIt = useRef(false)   // the next file is read, not only kept
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { if (edit?.hasImage) billImage.get(billKey(edit.id)).then(b => { if (alive.current) setSaved(b) }) }, [edit?.id, edit?.hasImage])

  const multi = linked.length > 1
  const isLinked = !!edit?.txnId || linked.length > 0
  const picking = !edit && source === 'pick' && !linked.length
  const items = mode === 'items' && !multi && kind === 'shared'
  const cashPart = both && !multi ? parse(cashText) : 0
  const plus = (a: number, b: number) => (cents(a) + cents(b)) / 100
  // what your transaction says you paid; a linked expense keeps to it, even when its bill is in another currency
  const bankRow = edit?.txnId ? txns.find(t => t.id === edit.txnId) : undefined
  const paid = multi ? undefined
    : bankRow ? snapshot(bankRow, trip.home)
    : edit?.txnId ? (edit.split.mode === 'items' && edit.charged && edit.currency !== trip.home ? { amount: edit.charged, currency: trip.home } : { amount: plus(edit.amount, -(edit.cash ?? 0)), currency: edit.currency })
    : linked.length === 1 ? snapshot(linked[0], trip.home) : undefined
  // typed in a foreign currency first and matched to the card charge later: the bill keeps its own amount and currency
  // (or a foreign receipt was scanned for a charge in the home currency)
  const own1st = !items && paid?.currency === trip.home && f.currency !== trip.home && (scannedCur === f.currency || (!!edit?.txnId && !!edit.charged && edit.currency === f.currency))
  const currency = paid && !items && !own1st ? paid.currency : f.currency
  const rule: ItemsRule = {
    mode: 'items',
    items: draftBill.rows.map(r => ({ name: r.name.trim(), price: parse(r.price), who: everyone.filter(id => r.who.includes(id)), ...(r.untaxed ? { untaxed: true } : {}) })),
    tax: parse(draftBill.tax), ...(cents(parse(draftBill.tip)) !== cents(parse(draftBill.discount)) ? { extra: (cents(parse(draftBill.tip)) - cents(parse(draftBill.discount))) / 100 } : {}),
  }
  const bill = itemBill(rule)
  const total = items ? bill.after / 100 : paid && !own1st ? plus(paid.amount, cashPart) : parse(f.amount)
  const match = !isLinked && kind !== 'other' && f.method === 'card' ? txns.find(t => t.id === matchId) : undefined
  const matched = match ? snapshot(match, trip.home) : undefined
  // a foreign bill on a home currency charge: the transaction is what the card took
  const took = matched ?? ((items || own1st) ? paid : undefined)
  const cross = !!took && took.currency === trip.home && currency !== trip.home
  const clash = items && !!paid && paid.currency !== currency && !cross
  const target = items && paid && paid.currency === currency ? { cents: cents(plus(paid.amount, cashPart)), label: cashPart ? 'Your transaction and the cash add up to' : 'Your transaction is' }
    : draftBill.scanned && Math.abs(draftBill.scanned - bill.after) > 1 ? { cents: draftBill.scanned, label: 'The bill says' } : null
  const foreign = currency !== trip.home
  // the rate already saved with an expense stays, unless its day or currency changes
  const kept = edit?.refRate && edit.currency === currency && edit.date === f.date ? edit.refRate : undefined
  const ref = useRate(currency, trip.home, f.date, foreign && !multi && !picking && !kept)
  const refRate = foreign ? kept ?? ref.rate : undefined
  const how = cross ? 'charged' : rateMode === 'charged' && f.method !== 'card' ? 'auto' : rateMode
  const forMe = kind === 'other' && takeOff ? (myPart.trim() ? parse(myPart) : total) : 0
  const rated = kind !== 'other' || takeOff
  const forTrip = foreign && kind !== 'other' && how === 'own' && f.method === 'cash' && allCash && parseRate(own) > 0
  const draftTrip: SplitTrip = forTrip ? { ...trip, cashRates: { ...trip.cashRates, [currency]: parseRate(own) } } : trip
  const cardCharged = cross ? took!.amount : how === 'charged' ? parse(charged) : 0

  const split: SplitRule = kind === 'mine' ? { mode: 'equal', among: [ME] } : kind === 'other' ? { mode: 'equal', among: [ME] }   // never the payer: nothing may ever bill them for it
     : items ? rule : mode === 'exact' && !multi
    ? { mode: 'exact', amounts: Object.fromEntries(everyone.map(id => [id, parse(exact[id] ?? '')] as const).filter(([, n]) => n !== 0)) }
    : { mode: 'equal', among: everyone.filter(id => among.includes(id)) }
  const draft: SplitExpense = {
    id: edit?.id ?? '', kind: 'expense', at: 0, tripId: trip.id, date: f.date, description: f.description.trim().slice(0, 120),
    amount: total, currency, method: paid ? 'card' : f.method, category: f.category, split,
    ...(edit?.txnId ? { txnId: edit.txnId } : linked.length === 1 ? { txnId: linked[0].id } : match ? { txnId: match.id } : {}),
    ...(cashPart > 0 && (paid || f.method === 'card') ? { cash: cashPart } : {}), ...(kind === 'other' ? { paidBy: payer, ...(forMe > 0 ? { forMe } : {}) } : {}),
    ...(foreign && cardCharged > 0 ? { charged: cardCharged } : {}),
    ...(foreign && how === 'own' && !forTrip && parseRate(own) > 0 ? { rate: parseRate(own) } : {}),
    ...(refRate ? { refRate } : {}),
  }
  const native = nativeShares(draft)
  const converted = homeTotal(draft, draftTrip)
  const shares = homeShares(draft, draftTrip)
  const askSkip = (!isLinked || cashPart > 0) && (!match || cashPart > 0) && kind !== 'other' && !!native?.[ME]
  const left = cents(total) - everyone.reduce((a, id) => a + cents(parse(exact[id] ?? '')), 0)
  const cashRate = f.method === 'cash' ? trip.cashRates?.[currency] : undefined

  const choose = (list: Txn[]) => {
    setErr('')
    setLinked(list); setScannedCur(''); setPayHint('')
    setRateMode('auto'); setOwn(''); setCharged('')
    if (list.length === 1) { const s = snapshot(list[0], trip.home); setF({ ...s, amount: String(s.amount) }) }
    if (list.length > 1) setMode('equal')
  }
  const hasFriend = (ids: string[]) => ids.some(id => id !== ME)

  const read = async (file: File) => {
    const mine = ++scans.current
    setScanErr(''); setScanning(true)
    try {
      const { bill: b, blob } = await scanBill(apiKey, file)
      if (!alive.current || mine !== scans.current) return
      const cur = CURRENCIES.includes(b.currency) ? b.currency : ''
      setF(x => ({ ...x, description: b.merchant.slice(0, 120) || x.description, date: validDate(b.date) ? b.date : x.date, currency: cur || x.currency }))
      if (cur && cur !== f.currency) { setRateMode('auto'); setOwn(''); setCharged('') }
      // nobody is assigned: that is for you to say
      if (b.total) set({ amount: String(b.total) })
      setScannedCur(cur); setPayHint('')
      // how it was paid, when the bill says so; your bank transaction can only be the card part, in its own or the home currency
      if (b.cash === 'unclear' || (b.cash !== undefined && paid && cur && cur !== paid.currency && paid.currency !== trip.home)) setPayHint('Could not tell how much was cash and how much was card. Check how this was paid.')
      else if (b.cash !== undefined) {
        const mixed = b.cash > 0 && b.cash < b.total
        setBoth(mixed); setCashText(mixed ? String(b.cash) : '')
        if (!isLinked) set({ method: b.cash > 0 && !mixed ? 'cash' : 'card' })
      }
      setDraftBill({ rows: b.items.slice(0, 300).map(i => toRow({ ...i, who: [] })), tax: b.tax ? String(b.tax) : '', tip: b.tip ? String(b.tip) : '', discount: b.discount ? String(b.discount) : '', scanned: b.total ? cents(b.total) : null })
      setShot(blob); setNoPhoto(false)
    } catch (e) {
      if (alive.current && mine === scans.current) setScanErr((e as Error).message)
    } finally {
      if (alive.current && mine === scans.current) setScanning(false)
    }
  }

  /** Keeps a receipt with an expense that is not split item by item. Nothing is read from it or sent anywhere. */
  const attach = async (file: File) => {
    setScanErr('')
    try { const { blob } = await prepare(file); if (alive.current) { setShot(blob); setNoPhoto(false) } } catch (e) { if (alive.current) setScanErr((e as Error).message) }
  }
  // card charges that could be this expense, closest first: the bank often posts them days later
  const used = new Set(Object.values(splits).flatMap(x => (x.kind === 'expense' && x.txnId ? [x.txnId] : [])))
  const daysOff = (t: Txn) => (Date.parse(t.date) - Date.parse(f.date)) / 864e5
  const guess = converted ? converted.total - converted.cash : 0
  const matches = isLinked || multi || f.method !== 'card' || kind === 'other' ? [] : txns
    .filter(t => t.amount < 0 && !t.pending && !t.covered && !t.id.startsWith('sw:') && !used.has(t.id) && daysOff(t) >= -2 && daysOff(t) <= 14 && [currency, trip.home].includes(t.currency || trip.home))
    .sort((a, b) => Math.abs(cents(-a.amount) - guess) - Math.abs(cents(-b.amount) - guess)).slice(0, 25)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (picking) return
    setErr('')
    if (multi) {
      if (kind === 'shared' && !hasFriend(among)) return setErr('Tick at least one friend.')
      setBusy(true)
      const recs = await Promise.all(linked.map(async t => {
        const s = snapshot(t, trip.home)
        const r = s.currency === trip.home ? undefined : await invest.fx(s.currency, trip.home, s.date).then(x => x.rate).catch(() => undefined)
        return { id: newId('expense'), kind: 'expense', at: 0, tripId: trip.id, ...s, split, txnId: t.id, ...(r ? { refRate: r } : {}) } satisfies SplitExpense
      }))
      onSave(recs, [])
      const missing = recs.filter(r => !homeTotal(r, trip)).length
      say(`${recs.length} expenses added${missing ? `, ${missing} still need a rate` : ''}`)
      return onDone()
    }
    if (items) {
      if (bill.problem) return setErr(PROBLEM[bill.problem])
      if (bill.unassigned.length) return setErr('Give every item a person first.')
      if (clash) return setErr(`This was charged in ${paid!.currency}, so the bill has to be in ${paid!.currency}.`)
      if (target && paid && paid.currency === currency && target.cents !== bill.after) return setErr(`The bill must add up to the ${show(target.cents, currency)} you paid.`)
    }
    if (!okAmount(total)) return setErr('Enter an amount above zero.')
    if (!validDate(f.date)) return setErr('Pick a date, today or earlier.')
    if (!draft.description) return setErr('Add a short description.')
    if (!native) return setErr(mode === 'exact' ? `The amounts must add up to ${show(cents(total), currency)}.` : 'Tick at least one person.')
    if (both && !(cashPart > 0 && cents(cashPart) < cents(total))) return setErr('The cash part must be above zero and less than the total.')
    if (matched && matched.currency === currency && cents(matched.amount) !== cents(total) - cents(cashPart)) return setErr(`That transaction is ${show(cents(matched.amount), currency)}, but the card part here is ${show(cents(total) - cents(cashPart), currency)}.`)
    if (kind === 'other' && !payer) return setErr('Pick who paid.')
    if (kind === 'other' && takeOff && !(forMe > 0 && cents(forMe) <= cents(total))) return setErr('Your part must be above zero and no more than the total.')
    if (kind === 'shared' && !hasFriend(Object.keys(native))) return setErr('Give at least one friend a share.')
    if (foreign && rated && how === 'own' && !parseRate(own)) return setErr('Enter your rate, or switch back to the usual rate.')
    if (foreign && rated && how === 'charged' && !okAmount(cardCharged)) return setErr('Enter what the card charged, or switch back to the usual rate.')
    const id = edit?.id ?? newId('expense')
    setBusy(true)
    const hasImage = shot ? await billImage.put(billKey(id), shot) : !noPhoto && !!edit?.hasImage
    if (noPhoto && !shot && edit?.hasImage) billImage.del(billKey(id))
    // blank lines are left out, and an unnamed one gets a number
    const done: SplitRule = draft.split.mode === 'items' ? { ...draft.split, items: draft.split.items.filter(i => i.name || i.price).map((i, n) => ({ ...i, name: i.name || `Item ${n + 1}` })) } : draft.split
    const rec: SplitExpense = { ...draft, split: done, id, ...(hasImage ? { hasImage } : {}), ...(askSkip && !countMine ? { skipMine: true } : {}) }
    onSave(forTrip ? [draftTrip, rec] : [rec], [])
    say(edit ? 'Expense saved' : 'Expense added')
    onDone()
  }

  const currencies = [...new Set([trip.home, 'USD', ...CURRENCIES, currency])]
  const categories = [...new Set([...CATEGORIES.map(c => c.name), f.category])]

  return (
    <form className="sp-form" onSubmit={submit} noValidate>
      {!edit && !txn && !linked.length && <Seg label="Source" value={source} onChange={setSource} options={[['type', 'Type it in'], ['pick', 'Pick from my transactions']]} />}
      {picking ? <Picker trip={trip} splits={splits} txns={txns} feed={feed} onPick={choose} onType={() => setSource('type')} /> : <>
        <div className="sp-field"><span>What is this?</span><Seg label="What is this?" value={kind} onChange={setKind} options={[['shared', 'I paid for friends'], ['mine', 'Only for me'], ...(isLinked ? [] : [['other', 'A friend paid'] as [Kind, string]])]} /></div>
        {kind !== 'shared' && <p className="muted small">{kind === 'mine' ? 'Kept with the trip. No friend owes any of it, and it is never on a request.' : takeOff ? 'Your part comes off what they owe you, counts as your spending, and is listed on their request.' : 'Only a record. It changes no balance or spending, and it is never on a request.'}</p>}
        {kind === 'other' && <div className="add-grid"><label className="wide">Who paid<select value={payer} onChange={e => setPayer(e.target.value)}>{trip.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label></div>}
        {kind === 'other' && <label className="sp-check"><input type="checkbox" checked={takeOff} onChange={e => setTakeOff(e.target.checked)} /> Take my part off what they owe me</label>}
        {kind === 'other' && takeOff && <div className="add-grid"><label className="wide">My part ({currency})<input type="text" inputMode="decimal" autoComplete="off" placeholder={okAmount(total) ? `${total.toFixed(2)}, all of it` : 'All of it'} value={myPart} onChange={e => setMyPart(e.target.value)} /></label></div>}
        {isLinked && <div className="acc-note">From your transactions{multi ? `: ${linked.length} picked, all split the same way.` : '. The amount and currency stay as charged.'}</div>}
        {!edit && !txn && linked.length > 0 && <button type="button" className="btn" onClick={() => { setLinked([]); setF(blankFields(trip.home)) }}>Change selection</button>}
        {multi ? (
          <ul className="sp-list">{linked.map(t => { const s = snapshot(t, trip.home); return <li key={t.id}><div className="sp-what"><b>{s.description}</b><span className="muted tiny">{fmtDate(s.date)}</span></div><div className="sp-amt num"><b>{show(cents(s.amount), s.currency)}</b></div></li> })}</ul>
        ) : <>
          <div className="add-grid">
            <label>{items ? 'Total from the items' : 'Amount'}<input type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" readOnly={(isLinked && !own1st) || items} value={items ? (bill.after ? money2(bill.after) : '') : paid && !own1st ? String(total) : f.amount} onChange={e => set({ amount: e.target.value })} /></label>
            <label>{items ? 'Bill currency' : 'Currency'}<select disabled={isLinked && !(items && (paid?.currency === trip.home || clash))} value={currency} onChange={e => { set({ currency: e.target.value }); setRateMode('auto'); setOwn(''); setCharged('') }}>{currencies.map(c => <option key={c}>{c}</option>)}</select></label>
          </div>
          <div className="sp-field"><span>Paid with</span><Seg label="Paid with" value={both ? 'both' : f.method} onChange={v => { setPayHint(''); setBoth(v === 'both'); set({ method: v === 'cash' ? 'cash' : 'card' }) }} options={[['card', 'Card'], ...(isLinked ? [] : [['cash', 'Cash'] as ['cash', string]]), ['both', 'Card and cash']]} /></div>
          {payHint && <p className="sp-wait" role="status">{payHint}</p>}
          {both && <div className="add-grid"><label className="wide">Paid in cash ({currency})<input type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={cashText} onChange={e => setCashText(e.target.value)} /></label></div>}
          {both && cashPart > 0 && cents(cashPart) < cents(total) && <p className="muted small" aria-live="polite">{show(cents(total) - cents(cashPart), currency)} by card and {show(cents(cashPart), currency)} in cash, {show(cents(total), currency)} in total.</p>}
          <div className="add-grid">
            <label>Date<input type="date" max={today()} value={f.date} onChange={e => set({ date: e.target.value })} /></label>
            <label>Category<select value={f.category} onChange={e => set({ category: e.target.value })}>{categories.map(c => <option key={c}>{c}</option>)}</select></label>
            <label className="wide">Description<input type="text" autoComplete="off" placeholder="Dinner, fuel, hotel" maxLength={120} value={f.description} onChange={e => set({ description: e.target.value })} /></label>
          </div>
        </>}

        {matches.length > 0 && !multi && <div className="add-grid"><label className="wide">Already in your bank? Match it (optional)<select value={matchId} onChange={e => setMatchId(e.target.value)}>
          <option value="">Not there yet</option>
          {matches.map(t => <option key={t.id} value={t.id}>{fmtDate(t.date)} · {show(cents(-t.amount), t.currency || trip.home)} · {t.description}{t.account ? ` · ${t.account}` : ''}</option>)}
        </select></label></div>}
        {cross && <p className="muted">Your card took {show(cents(took!.amount), trip.home)} for {cashPart > 0 ? 'the card part of ' : ''}this {currency} bill, so that is what is shared.</p>}
        {foreign && !multi && !cross && rated && (
          <fieldset>
            <legend>Exchange rate</legend>
            <Seg label="Exchange rate" value={how} onChange={setRateMode} options={[['auto', 'Usual rate'], ['own', 'My own rate'], ...(f.method === 'card' ? [['charged', `Card charged in ${trip.home}`] as ['charged', string]] : [])]} />
            {how === 'own' && <>
              <div className="add-grid"><label className="wide">1 {currency} in {trip.home}<input type="text" inputMode="decimal" autoComplete="off" value={own} onChange={e => setOwn(e.target.value)} /></label></div>
              {f.method === 'cash' && kind !== 'other' && <label className="sp-check"><input type="checkbox" checked={allCash} onChange={e => setAllCash(e.target.checked)} /> Use this rate for all {currency} cash on this trip</label>}
            </>}
            {how === 'charged' && <div className="add-grid"><label className="wide">Charged in {trip.home}{both && ', card part'}<input type="text" inputMode="decimal" autoComplete="off" value={charged} onChange={e => setCharged(e.target.value)} /></label></div>}
            <p className="muted" aria-live="polite">
              {converted && okAmount(total)
                ? <>{show(cents(total), currency)} = {show(converted.total, trip.home)} at {shortRate(converted.rate)}, {converted.from === 'reference' ? `ECB rate for ${fmtDate(ref.date ?? f.date)}` : RATE_LABEL[converted.from]}</>
                : ref.loading ? 'Getting the rate…'
                : ref.failed ? 'Could not get a rate. You can save anyway; it will show as needing a rate.'
                : converted ? `1 ${currency} = ${shortRate(converted.rate)} ${trip.home}` : ''}
            </p>
            {cashRate && how === 'auto' && <button type="button" className="btn" onClick={() => { const cashRates = { ...trip.cashRates }; delete cashRates[currency]; onSave([{ ...trip, cashRates }], []) }}>Stop using the trip&rsquo;s {currency} cash rate</button>}
          </fieldset>
        )}
        {foreign && multi && <p className="muted small">Each one is converted at the rate for its own day.</p>}

        {kind === 'shared' && <fieldset>
          <legend>Split between</legend>
          {!multi && <Seg label="How to split" value={mode} onChange={setMode} options={[['equal', 'Equally'], ['exact', 'Exact amounts'], ['items', 'By item']]} />}
          {items && <>
            <div className="chips-row">
              <button type="button" className="btn" disabled={scanning || !apiKey} onClick={() => fileRef.current?.click()}><Camera size={16} /> {scanning ? 'Reading the bill…' : photo ? 'Replace bill' : 'Scan a bill'}</button>
              {photo && <button type="button" className="btn" disabled={scanning} onClick={() => { setShot(undefined); setNoPhoto(true) }}><Trash size={15} /> Remove photo</button>}
            </div>
            <p className="muted small" aria-live="polite">{scanning ? 'Reading the bill…' : 'The photo is sent to Google Gemini to read it. You can also type the items.'}</p>
            {!apiKey && <div className="acc-note bad" role="status">Reading bills uses the AI assistant. Open the assistant (chat icon) and add a Gemini API key first.</div>}
          </>}
          {items && photo && <Photo blob={photo} />}
          {items && <BillItems trip={trip} everyone={everyone} currency={currency} draft={draftBill} setDraft={setDraftBill} bill={bill} shares={shares} target={target} />}
          {!items && everyone.map(id => {
            const who = nameOf(trip, id), n = native?.[id]
            const each = !multi && n ? <span className="muted num">{show(n, currency)}{foreign && shares && <> · {show(shares[id] ?? 0, trip.home)}</>}</span> : null
            return mode === 'equal' || multi
              ? <label className="sp-check" key={id}><input type="checkbox" checked={among.includes(id)} onChange={e => setAmong(x => (e.target.checked ? [...x, id] : x.filter(y => y !== id)))} /><span className="grow">{who}</span>{each}</label>
              : <label className="sp-exact" key={id}><span className="grow">{who}{each && foreign && <small className="muted num">{shares ? show(shares[id] ?? 0, trip.home) : ''}</small>}</span><input type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={exact[id] ?? ''} onChange={e => setExact(x => ({ ...x, [id]: e.target.value }))} /></label>
          })}
          {mode === 'exact' && !multi && okAmount(total) && <p className="muted" aria-live="polite">{left === 0 ? 'All assigned.' : left > 0 ? `Left to assign: ${show(left, currency)}` : `Over by ${show(-left, currency)}`}</p>}
          {!items && <div className="chips-row">
            {trip.people.map(p => <button type="button" className="btn" key={p.id} onClick={() => { setMode('equal'); setAmong([p.id]) }}>{p.name} owes all of it</button>)}
          </div>}
        </fieldset>}
        {!multi && <input ref={fileRef} type="file" accept="image/*,application/pdf" hidden onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) (items || readIt.current ? read : attach)(file) }} />}
        {!multi && !items && <>
          <div className="chips-row">
            <button type="button" className="btn" disabled={scanning || !apiKey} onClick={() => { readIt.current = true; fileRef.current?.click() }}><Camera size={16} /> {scanning ? 'Reading the receipt…' : 'Scan receipt'}</button>
            <button type="button" className="btn" disabled={scanning} onClick={() => { readIt.current = false; fileRef.current?.click() }}>{photo ? 'Replace photo' : 'Add photo only'}</button>
            {photo && <button type="button" className="btn" onClick={() => { setShot(undefined); setNoPhoto(true) }}><Trash size={15} /> Remove receipt</button>}
          </div>
          <p className="muted small">Scanning fills in the shop, date, amount, and what you paid in cash and by card. It sends the photo to Google Gemini.</p>
          {photo && <Photo blob={photo} />}
        </>}
        {scanErr && <p className="act-err" role="alert">{scanErr}</p>}

        {askSkip && <div>
          <label className="sp-check"><input type="checkbox" checked={countMine} onChange={e => setCountMine(e.target.checked)} /> Count my share in my spending</label>
          <p className="muted small">Turn this off if the cash withdrawal already shows in your spending, so it is not counted twice.</p>
        </div>}
        {err && <p className="act-err" role="alert">{err}</p>}
        <div className="add-actions">
          <button className="btn primary" type="submit" disabled={busy || scanning || (!multi && ref.loading)}>{busy ? 'Saving…' : edit ? 'Save expense' : multi ? `Add ${linked.length} expenses` : 'Add expense'}</button>
        </div>
      </>}
    </form>
  )
}

function Picker({ trip, splits, txns, feed, onPick, onType }: { trip: SplitTrip; splits: Splits; txns: Txn[]; feed: BankFeed; onPick: (t: Txn[]) => void; onType: () => void }) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<string[]>([])
  const [limit, setLimit] = useState(30)
  const used = new Set(Object.values(splits).flatMap(r => (r.kind === 'expense' && r.txnId ? [r.txnId] : [])))
  const rows = txns
    .filter(t => t.amount < 0 && !t.pending && !t.covered && !t.id.startsWith('sw:') && !used.has(t.id) && `${t.description} ${t.account ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => b.date.localeCompare(a.date))
  return (
    <>
      <input type="search" aria-label="Search your transactions" placeholder="Search your transactions…" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }} />
      {feed.items.length > 0 && <div className="sp-feed">
        <p className="muted small">{feed.items.map(i => `${i.name}: newest ${i.newest ? fmtDate(i.newest) : 'none yet'}`).join(' · ')}. Card purchases only arrive once the bank posts them, which can take days. You can <button type="button" className="sp-link" onClick={onType}>type one in now</button> and match it later.</p>
        <button type="button" className="btn" disabled={feed.busy} onClick={feed.check}>{feed.busy ? 'Checking…' : 'Check for new'}</button>
      </div>}
      {!rows.length && <p className="muted">No transactions to pick.</p>}
      <div>
        {rows.slice(0, limit).map(t => (
          <label className="sp-check sp-pick" key={t.id}>
            <input type="checkbox" checked={sel.includes(t.id)} onChange={e => setSel(x => (e.target.checked ? [...x, t.id] : x.filter(y => y !== t.id)))} />
            <span className="grow">{t.description}<small className="muted">{fmtDate(t.date)}{t.account ? ` · ${t.account}` : ''}{isTransfer(t) && ' · transfer'}</small></span>
            <span className="num">{show(cents(-t.amount), t.currency || trip.home)}</span>
          </label>
        ))}
      </div>
      {rows.length > limit && <button type="button" className="btn" onClick={() => setLimit(l => l + 50)}>Show more</button>}
      <div className="add-actions sp-sticky">
        <button type="button" className="btn primary" disabled={!sel.length} onClick={() => onPick(sel.flatMap(id => txns.find(t => t.id === id) ?? []))}>{sel.length > 1 ? `Split ${sel.length} transactions` : 'Split this transaction'}</button>
      </div>
    </>
  )
}

function RepayForm({ trip, totals, splits, txns, edit, personId, onSave, onDone, say }: {
  trip: SplitTrip; totals: TripTotals; splits: Splits; txns: Txn[]; edit?: SplitPayment; personId?: string; onSave: Save; onDone: () => void; say: (m: string) => void
}) {
  const [person, setPerson] = useState(edit?.personId ?? personId ?? totals.people.find(b => b.balance > 0)?.person.id ?? trip.people[0]?.id ?? '')
  const [currency, setCurrency] = useState(edit?.currency ?? trip.home)
  const [typed, setTyped] = useState<string | null>(edit ? String(edit.amount) : null)   // null: follow what they still owe
  const [typedRate, setTypedRate] = useState<string | null>(null)
  const [date, setDate] = useState(edit?.date ?? today())
  const [method, setMethod] = useState<SplitPayment['method']>(edit?.method ?? 'etransfer')
  const [txnId, setTxnId] = useState(edit?.txnId ?? '')
  const [err, setErr] = useState('')

  const b = totals.people.find(x => x.person.id === person)
  const foreign = currency !== trip.home
  const savedRate = edit && edit.currency === currency ? edit.rate : undefined
  const theirs = b ? personRate(b, currency) ?? undefined : undefined
  const ref = useRate(currency, trip.home, date, foreign && !savedRate && !theirs && typedRate === null)
  const dflt = savedRate ?? theirs ?? ref.rate
  const rate = !foreign ? 1 : typedRate === null ? dflt ?? 0 : parseRate(typedRate)
  const owing = (b?.balance ?? 0) + (edit && edit.personId === person ? paymentHome(edit, trip.home) ?? 0 : 0)
  const amountText = typed ?? (owing > 0 && rate > 0 ? (Math.round(owing / rate) / 100).toFixed(2) : '')
  const amount = parse(amountText)

  // what is left of each deposit after every other repayment linked to it
  const linkedTo = (id: string) => Object.values(splits).reduce((a, r) => a + (r.kind === 'payment' && r.txnId === id && r.id !== edit?.id ? cents(r.amount) : 0), 0)
  const day = (d: string) => Date.parse(d) / 864e5
  const far = (t: Txn, rest: number) => {
    const c = t.currency || trip.home
    return c === currency ? Math.abs(rest - cents(amount)) : c === trip.home ? Math.abs(rest - cents(amount * rate)) : Infinity
  }
  const deposits = txns
    .filter(t => t.id === txnId || (t.amount > 0 && !t.pending && !t.covered && !t.id.startsWith('sw:') && Math.abs(day(t.date) - day(date)) <= 30))
    .map(t => ({ t, rest: cents(t.amount) - linkedTo(t.id) }))
    .filter(d => d.rest > 0)
    .sort((x, y) => far(x.t, x.rest) - far(y.t, y.rest))
  const chosen = deposits.find(d => d.t.id === txnId)

  const pick = (id: string) => {
    setTxnId(id)
    const d = deposits.find(x => x.t.id === id)
    if (!d) return
    setCurrency(d.t.currency || trip.home); setTyped((d.rest / 100).toFixed(2)); setDate(d.t.date); setTypedRate(null)
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!b) return setErr('Pick a friend.')
    if (!okAmount(amount)) return setErr('Enter an amount above zero.')
    if (!validDate(date)) return setErr('Pick a date, today or earlier.')
    if (!(rate > 0)) return setErr(`Enter what 1 ${currency} is worth in ${trip.home}.`)
    if (chosen && cents(amount) > chosen.rest) return setErr(`Only ${show(chosen.rest, currency)} of that deposit is left.`)
    onSave([{ id: edit?.id ?? newId('payment'), kind: 'payment', at: 0, tripId: trip.id, personId: person, date, amount, currency, method, ...(foreign ? { rate } : {}), ...(txnId ? { txnId } : {}) }], [])
    say(edit ? 'Repayment saved' : `Repayment from ${b.person.name} recorded`)
    onDone()
  }

  return (
    <form className="sp-form" onSubmit={submit} noValidate>
      <div className="add-grid">
        <label className="wide">Friend<select value={person} onChange={e => setPerson(e.target.value)}>{trip.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Amount<input type="text" inputMode="decimal" autoComplete="off" placeholder="0.00" value={amountText} onChange={e => setTyped(e.target.value)} /></label>
        <label>Currency<select disabled={!!txnId} value={currency} onChange={e => { setCurrency(e.target.value); setTypedRate(null) }}>{[...new Set([trip.home, 'USD', ...CURRENCIES, currency])].map(c => <option key={c}>{c}</option>)}</select></label>
        {foreign && <label className="wide">1 {currency} in {trip.home}<input type="text" inputMode="decimal" autoComplete="off" value={typedRate ?? (dflt ? String(+dflt.toFixed(6)) : '')} onChange={e => setTypedRate(e.target.value)} /></label>}
        <label>Date<input type="date" max={today()} value={date} onChange={e => setDate(e.target.value)} /></label>
      </div>
      {foreign && <p className="muted" aria-live="polite">
        {rate > 0 && amount > 0 ? `${show(cents(amount), currency)} = ${show(cents(amount * rate), trip.home)}` : ref.loading ? 'Getting the rate…' : ref.failed ? 'Could not get a rate. Enter one yourself.' : ''}
      </p>}
      <div className="sp-field"><span>Method</span><Seg label="Method" value={method} onChange={setMethod} options={[['etransfer', 'e-Transfer'], ['cash', 'Cash'], ['other', 'Other']]} /></div>
      <div className="add-grid">
        <label className="wide">Which deposit was it? (optional)<select value={txnId} onChange={e => pick(e.target.value)}>
          <option value="">Not linked</option>
          {deposits.map(({ t, rest }) => <option key={t.id} value={t.id}>{fmtDate(t.date)} · {show(rest, t.currency || trip.home)} · {t.description}</option>)}
        </select></label>
      </div>
      <p className="muted small">Linking the deposit stops it from being counted as income.</p>
      {err && <p className="act-err" role="alert">{err}</p>}
      <div className="add-actions"><button className="btn primary" type="submit">{edit ? 'Save repayment' : 'Record repayment'}</button></div>
    </form>
  )
}
