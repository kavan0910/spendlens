import { useState } from 'react'
import { Plus, X } from '@phosphor-icons/react'
import { CATEGORIES, kindOf } from './lib/categorize'
import type { Txn } from './lib/types'

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

/** A form to add a transaction the bank has not reported (for example a prepaid card purchase). */
export function AddTxn({ accounts, home, onAdd }: { accounts: string[]; home: string; onAdd: (t: Txn) => void }) {
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<'out' | 'in'>('out')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [desc, setDesc] = useState('')
  const [cat, setCat] = useState('Other')
  const [acct, setAcct] = useState('')
  const [err, setErr] = useState('')

  const reset = () => { setAmount(''); setDesc(''); setErr(''); setDate(today()); setCat('Other'); setKind('out') }
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const n = Number(amount.replace(/,/g, ''))
    if (!Number.isFinite(n) || n <= 0) return setErr('Enter an amount above zero.')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return setErr('Pick a date.')
    if (!desc.trim()) return setErr('Add a short description, like the shop name.')
    onAdd({
      id: `manual:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
      date, description: desc.trim().slice(0, 120), amount: Math.round(n * 100) / 100 * (kind === 'out' ? -1 : 1),
      category: cat, source: 'Added by hand', account: acct.trim() || undefined, currency: home, manual: true,
    })
    reset(); setOpen(false)
  }

  if (!open) return <button className="btn noprint" onClick={() => setOpen(true)}><Plus size={16} /> Add transaction</button>
  return (
    <form className="add-txn noprint" onSubmit={submit}>
      <div className="add-head"><b>Add a transaction</b>
        <button type="button" className="btn icon-btn" aria-label="Close" onClick={() => { reset(); setOpen(false) }}><X size={15} /></button></div>
      <div className="seg" role="radiogroup" aria-label="Money">
        <button type="button" role="radio" aria-checked={kind === 'out'} className={kind === 'out' ? 'on' : ''} onClick={() => setKind('out')}>Money out</button>
        <button type="button" role="radio" aria-checked={kind === 'in'} className={kind === 'in' ? 'on' : ''} onClick={() => setKind('in')}>Money in</button>
      </div>
      <div className="add-grid">
        <label>Amount ({home})<input inputMode="decimal" autoComplete="off" placeholder="0.00" value={amount} onChange={e => setAmount(e.target.value)} /></label>
        <label>Date<input type="date" value={date} max={today()} onChange={e => setDate(e.target.value)} /></label>
        <label className="wide">Description<input autoComplete="off" placeholder="Shop or person" value={desc} onChange={e => setDesc(e.target.value)} maxLength={120} /></label>
        <label>Category<select value={cat} onChange={e => setCat(e.target.value)}>{CATEGORIES.map(c => <option key={c.name}>{c.name}</option>)}</select></label>
        <label>Account (optional)<input list="add-accts" autoComplete="off" placeholder="EQ Bank card" value={acct} onChange={e => setAcct(e.target.value)} maxLength={60} />
          <datalist id="add-accts">{[...new Set([...accounts, 'EQ Bank card', 'Cash'])].map(a => <option key={a} value={a} />)}</datalist></label>
      </div>
      {kindOf(cat) === 'transfer' && <p className="muted small">Transfers are left out of spending and income.</p>}
      <p className="muted small">If your bank reports this same purchase later, delete this one so it is not counted twice.</p>
      {err && <p className="act-err" role="alert">{err}</p>}
      <div className="add-actions"><button className="btn primary" type="submit"><Plus size={16} /> Add</button></div>
    </form>
  )
}
