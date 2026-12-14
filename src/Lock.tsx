import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { DeviceMobile, LockSimple, LockSimpleOpen, ScanSmiley, Trash, Wallet } from '@phosphor-icons/react'
import { NO_LOCK, NoPasskeyHere, addThisDevice, cachedLock, fetchLock, lockNow, lockSupported, mine, removeDevice, setLock, unlock, type LockState } from './lib/lock'

const msg = (e: unknown) => {
  const n = (e as Error)?.name
  if (n === 'NotAllowedError' || n === 'AbortError') return 'Not unlocked. Try again.'
  return (e as Error)?.message || 'Could not unlock.'
}

/**
 * Shows the lock screen instead of the app until the device check passes. The app is not mounted while locked.
 * The setting comes from the server, so the Home Screen app (separate storage from Safari) is locked too.
 */
export function LockGate({ children }: { children: ReactNode }) {
  const cached = cachedLock()
  const [state, setState] = useState<LockState | null>(cached)
  const [locked, setLocked] = useState(!!cached?.required)
  const [known, setKnown] = useState(!!cached)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const hiddenAt = useRef(0)
  const stateRef = useRef(state)
  stateRef.current = state

  // ask the server; until it answers (first visit on a device) nothing is shown
  useEffect(() => {
    let dead = false
    const giveUp = setTimeout(() => { if (!dead) setKnown(true) }, 5000)
    fetchLock().then(s => { if (dead) return; setState(s); if (s.required && !cached?.required) setLocked(true); else if (!s.required) setLocked(false); setKnown(true) })
      .catch(() => { if (!dead) setKnown(true) })
    return () => { dead = true; clearTimeout(giveUp) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const run = useCallback(async () => {
    if (busy || !stateRef.current) return
    setBusy(true); setErr('')
    try { await unlock(stateRef.current); setLocked(false) } catch (e) { if (!(e instanceof NoPasskeyHere)) setErr(msg(e)) } finally { setBusy(false) }
  }, [busy])

  const setUp = async () => {
    setBusy(true); setErr('')
    try { const s = await addThisDevice(false); setState(s); setLocked(false) } catch (e) { setErr(msg(e)) } finally { setBusy(false) }
  }

  useEffect(() => {
    const onVis = () => {
      const s = stateRef.current
      if (document.hidden) { hiddenAt.current = Date.now(); return }
      if (s?.required && hiddenAt.current && Date.now() - hiddenAt.current >= s.awayMin * 60_000) setLocked(true)
      fetchLock().then(n => { setState(n); if (!n.required) setLocked(false) }).catch(() => {})
    }
    document.addEventListener('visibilitychange', onVis)
    const onLock = () => { if (stateRef.current?.required) setLocked(true) }
    const onChange = (e: Event) => setState((e as CustomEvent<LockState>).detail)
    window.addEventListener('spendlens:lock-now', onLock)
    window.addEventListener('spendlens:lock-changed', onChange)
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('spendlens:lock-now', onLock); window.removeEventListener('spendlens:lock-changed', onChange) }
  }, [])

  // Try the prompt straight away; iOS may need a tap first, and then the button below does it.
  useEffect(() => { if (locked && state && mine(state).length) run() }, [locked, !!state]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!known) return <main className="lockscreen" aria-busy="true"><div className="logo"><Wallet size={20} weight="bold" /></div></main>
  if (!locked) return <>{children}</>
  const here = state ? mine(state).length > 0 : true
  return (
    <main className="lockscreen" aria-labelledby="lock-title">
      <div className="logo"><Wallet size={20} weight="bold" /></div>
      <h1 id="lock-title" className="heading-3">SpendLens is locked</h1>
      {here ? <>
        <p className="muted">Use Face ID or your device passcode to open it.</p>
        <button className="btn primary big-btn" onClick={run} disabled={busy}><LockSimpleOpen size={18} /> {busy ? 'Waiting for Face ID' : 'Unlock'}</button>
      </> : <>
        <p className="muted">The Face ID lock is on, but this device has not been set up yet. Set it up with this device's Face ID or passcode to open SpendLens.</p>
        <button className="btn primary big-btn" onClick={setUp} disabled={busy}><ScanSmiley size={18} /> {busy ? 'Waiting for Face ID' : 'Set up Face ID on this device'}</button>
      </>}
      {err && <p className="lock-err" role="alert">{err}</p>}
    </main>
  )
}

const AWAY_LABEL: Record<number, string> = { 0: 'Every time it is closed', 1: 'After 1 minute away', 5: 'After 5 minutes away', 15: 'After 15 minutes away', 60: 'After 1 hour away' }
const when = (iso: string | null) => iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never'

/** Admin card: turn the Face ID lock on or off, choose when it locks again, and manage the devices set up for it. */
export function LockSettings() {
  const [s, setS] = useState<LockState>(cachedLock() ?? NO_LOCK)
  const [ok, setOk] = useState<boolean | null>(null)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => { lockSupported().then(setOk); fetchLock().then(setS).catch(e => setErr((e as Error).message)) }, [])
  const apply = (n: LockState) => { setS(n); window.dispatchEvent(new CustomEvent('spendlens:lock-changed', { detail: n })) }
  const act = async (key: string, fn: () => Promise<LockState>, done?: string) => {
    setBusy(key); setErr(''); setNote('')
    try { apply(await fn()); if (done) setNote(done) } catch (e) { setErr(msg(e)) } finally { setBusy('') }
  }
  const here = mine(s)
  const toggle = () => s.required
    ? act('toggle', () => setLock(s, { required: false }), 'Face ID lock is off on every device.')
    : act('toggle', async () => here.length ? setLock(s, { required: true }) : addThisDevice(true), 'Face ID lock is on. Other devices ask to set up Face ID the next time they open SpendLens.')

  return (
    <div className="card lock-card">
      <div className="card-head">
        <div><h3><LockSimple size={16} /> Face ID lock</h3>
          <p className="sub">Asks for Face ID, Touch ID or your device passcode before SpendLens opens, in Safari, the Home Screen app and on the Mac. One setting for every device; each device is set up once with its own Face ID.</p></div>
        <button type="button" className={`tr-toggle${s.required ? ' on' : ''}`} role="switch" aria-checked={s.required} onClick={toggle} disabled={!!busy || (ok === false && !s.required)}>
          <span className="switch-mini"><i /></span>{busy === 'toggle' ? 'Waiting…' : s.required ? 'On' : 'Off'}
        </button>
      </div>
      {ok === false && <p className="muted small">This browser has no Face ID, Touch ID or passcode check available, so it cannot be set up here. Open SpendLens on your iPhone or Mac to set it up.</p>}

      <div className="lock-rows">
        <label className="lock-row"><span>Lock again</span>
          <select value={s.awayMin} onChange={e => void act('away', () => setLock(s, { awayMin: Number(e.target.value) }))} disabled={!!busy || !s.required} aria-label="When SpendLens locks again">
            {Object.entries(AWAY_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        {s.required && <div className="lock-row"><span>Right now</span><button className="btn" onClick={lockNow}><LockSimple size={15} /> Lock now</button></div>}
      </div>

      <h3 style={{ marginTop: 20 }}>Devices set up <span className="muted small">({s.credentials.length})</span></h3>
      {s.credentials.length === 0 ? <p className="muted small">None yet. Turning the lock on sets up this device.</p> : (
        <ul className="lock-devices">{s.credentials.map(c => (
          <li key={c.id}>
            <DeviceMobile size={18} />
            <div className="grow"><b>{c.label}</b>{c.rpId === location.hostname.toLowerCase() && here.some(h => h.id === c.id) && <span className="tag mini ok" style={{ marginLeft: 6 }}>this address</span>}
              <div className="muted small">Set up {when(c.createdAt)} · last unlocked {when(c.lastUsed)}{c.rpId !== location.hostname.toLowerCase() ? ` · for ${c.rpId}` : ''}</div></div>
            <button className="btn icon-btn" title="Remove this device" aria-label={`Remove ${c.label}`} disabled={!!busy}
              onClick={() => { if (confirm(`Remove ${c.label}? It will ask to set up Face ID again the next time it opens SpendLens.`)) void act('rm' + c.id, () => removeDevice(s, c.id)) }}><Trash size={15} /></button>
          </li>
        ))}</ul>
      )}
      {ok && !here.length && s.credentials.length > 0 && <button className="btn" style={{ marginTop: 12 }} disabled={!!busy} onClick={() => void act('add', () => addThisDevice(false), 'This device is set up.')}><ScanSmiley size={15} /> Set up this device</button>}
      {err && <p className="act-err" role="alert">{err}</p>}
      {note && <p className="muted small" role="status">{note}</p>}
    </div>
  )
}
