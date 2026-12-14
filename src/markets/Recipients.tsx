import { useEffect, useState } from 'react'
import { Trash } from '@phosphor-icons/react'
import { markets } from '../lib/markets/api'

/** Who gets signal emails. Edited here, saved on the server, used by the scanner on its next pass. */
export default function Recipients() {
  const [list, setList] = useState<string[] | null>(null)
  const [draft, setDraft] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState('')
  useEffect(() => { markets.recipients().then(r => setList(r.recipients)).catch(e => setMsg({ ok: false, text: (e as Error).message })) }, [])
  const save = async (next: string[]) => {
    setBusy('save'); setMsg(null)
    try { const r = await markets.setRecipients(next); setList(r.recipients); return true } catch (e) { setMsg({ ok: false, text: (e as Error).message }); return false } finally { setBusy('') }
  }
  const add = async () => { const e = draft.trim().toLowerCase(); if (!e || !list) return; if (list.includes(e)) { setDraft(''); return } if (await save([...list, e])) setDraft('') }
  const test = async (to: string) => {
    setBusy(to); setMsg(null)
    try { await markets.testEmail(to); setMsg({ ok: true, text: `Test email sent to ${to}. Check the inbox and spam.` }) } catch (e) { setMsg({ ok: false, text: (e as Error).message }) } finally { setBusy('') }
  }
  return (
    <div className="card">
      <h3>Alert recipients</h3>
      <p className="sub">Everyone here gets each buy and sell signal email, one message each. Changes apply on the next scan.</p>
      <form className="tools" onSubmit={e => { e.preventDefault(); void add() }}>
        <input type="text" inputMode="email" value={draft} onChange={e => setDraft(e.target.value)} placeholder="name@example.com" aria-label="Email address to add" />
        <button className="btn primary" type="submit" disabled={!draft.trim() || busy !== ''}>Add</button>
      </form>
      {list == null ? <p className="muted">Loading…</p> : list.length === 0 ? <p className="muted">No recipients: signals are scanned but nobody is emailed.</p> : (
        <ul className="mk-rl">{list.map(a => (
          <li key={a} className="mk-rcpt"><span className="ell">{a}</span><span className="mk-grow" />
            <button className="btn" onClick={() => void test(a)} disabled={busy !== ''}>{busy === a ? 'Sending…' : 'Send test'}</button>
            <button className="icon" title={`Remove ${a}`} aria-label={`Remove ${a}`} disabled={busy !== ''} onClick={() => { if (confirm(`Stop emailing ${a}?`)) void save(list.filter(x => x !== a)) }}><Trash size={16} /></button>
          </li>
        ))}</ul>
      )}
      {msg && <p className={msg.ok ? 'mk-mail' : 'act-err'} role="status">{msg.text}</p>}
    </div>
  )
}

