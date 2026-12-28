import { useEffect, useRef, useState } from 'react'
import { CreditCard, Bank as Landmark, LinkSimple as Link2, Plugs as Plug, ArrowsClockwise as RefreshCw, Trash as Trash2, UploadSimple, UsersThree, X } from '@phosphor-icons/react'
import { ago, type BankItem } from './lib/bank'
import { commonPeople, parseSplitwiseCsv, recordsFromCsv, swStats, type SwCsv, type SwCsvFile } from './lib/splitwise'
import type { Txn } from './lib/types'
import type { BankHook } from './lib/useBank'

const STATUS: Record<BankItem['status'], { label: string; cls: string }> = {
  ok: { label: 'Synced', cls: 'ok' }, new: { label: 'Setting up', cls: '' }, pending: { label: 'Fetching history', cls: 'warn' },
  login_required: { label: 'Sign in again', cls: 'warn' }, error: { label: 'Error', cls: 'bad' },
}

export default function Accounts({ open, onClose, bank, fmt, txns, swCsv, onSwCsv }: { open: boolean; onClose: () => void; bank: BankHook; fmt: (n: number) => string; txns: Txn[]; swCsv: SwCsv | null; onSwCsv: (c: SwCsv | null) => void }) {
  const [swKey, setSwKey] = useState('')
  const [pending, setPending] = useState<{ files: SwCsvFile[]; names: string[]; me: string } | null>(null)
  const [swMsg, setSwMsg] = useState<{ text: string; bad?: boolean } | null>(null)
  const csvRef = useRef<HTMLInputElement>(null)
  // from a "sign in again" email: bring that bank's Reconnect button into view and focus it, once
  useEffect(() => {
    if (!open || !bank.signinId) return
    const t = setTimeout(() => {
      const el = document.querySelector<HTMLButtonElement>(`[data-reconnect="${CSS.escape(bank.signinId!)}"]`)
      el?.scrollIntoView({ block: 'center' }); el?.focus({ preventScroll: true })
    }, 50)
    return () => clearTimeout(t)
  }, [open, bank.signinId])
  if (!open) return null
  const { status, items, syncing, error } = bank
  const configured = !!status?.configured
  const sw = bank.splitwise
  const stats = swStats(txns)

  const finish = (files: SwCsvFile[], me: string) => {
    const records = recordsFromCsv(files, me)
    onSwCsv({ name: me, importedAt: Date.now(), files: files.length, records })
    setPending(null)
    setSwMsg(records.length
      ? { text: `Imported ${records.length} expenses and settle-ups for ${me}. Your share of the expenses is ${fmt(records.filter(r => !r.payment).reduce((a, r) => a + r.owed, 0))}.` }
      : { text: `No expenses involving ${me} were found in these files.`, bad: true })
  }
  const readCsv = async (list: FileList) => {
    setSwMsg(null)
    try {
      const files = await Promise.all([...list].map(async f => parseSplitwiseCsv(await f.text(), f.name)))
      const names = commonPeople(files)
      if (!names.length) throw new Error('No single person appears in all of these files. Pick files from groups you are in, or import them in one go from the same account.')
      const remembered = swCsv && names.includes(swCsv.name) ? swCsv.name : names[0]
      if (names.length === 1) finish(files, names[0]); else setPending({ files, names, me: remembered })
    } catch (e) { setSwMsg({ text: (e as Error).message, bad: true }) }
  }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="Connected accounts">
        <header>
          <div className="spark"><Landmark size={16} /></div>
          <div className="grow"><b>Connected accounts</b><div className="muted small">{items.length ? `${items.length} connection${items.length === 1 ? '' : 's'} · syncs every 5 minutes` : 'Bank & card sync'}</div></div>
          {items.length > 0 && <button className="icon" title="Sync now" aria-label="Sync now" onClick={() => bank.refresh()} disabled={syncing}><RefreshCw size={16} className={syncing ? 'spin' : ''} /></button>}
          <button className="icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </header>

        <div className="acc-body">
          {!bank.available && (
            <div className="acc-note">Bank connections need the SpendLens server. Run <code>npm run dev</code> (or <code>npm run start</code>) and open the app from there.</div>
          )}
          {error && <div className="acc-note bad" onClick={bank.clearError}>{error}</div>}

          {items.map(it => {
            const st = STATUS[it.status]
            const auto = bank.auto?.itemId === it.id ? bank.auto : null
            const working = auto?.state === 'running'
            return (
              <div className={`acc-item${it.id === bank.signinId ? ' acc-focus' : ''}`} key={it.id}>
                <div className="acc-head">
                  <div className="grow">
                    <div className="acc-name">{it.institution.name}{it.provider === 'demo' && <span className="tag mini">demo</span>}</div>
                    <div className="muted tiny">{it.count} transactions · last synced {ago(it.lastSync)}</div>
                  </div>
                  <span className={`tag ${st.cls}`}>{st.label}</span>
                </div>
                {it.error && <div className="acc-err">{friendlyError(it.error)}</div>}
                {it.investStatus === 'consent_required' && it.provider !== 'demo' && (
                  <div className="acc-note" style={{ marginTop: 10 }}>Investment accounts found. Plaid needs your permission to read holdings. <button className="tag warn" onClick={() => bank.openLink(it.id, undefined, { investments: true })}>Grant access</button></div>
                )}
                <div className="acc-list">
                  {it.accounts.map(a => (
                    <div className="acc-row" key={a.id}>
                      {a.type === 'credit' ? <CreditCard size={15} /> : <Landmark size={15} />}
                      <span className="grow">{a.name}{a.mask && <span className="muted"> ••{a.mask}</span>}</span>
                      {a.balance != null && <span className="num">{fmt(a.balance)}{a.type === 'credit' && <span className="muted tiny"> owed</span>}</span>}
                    </div>
                  ))}
                </div>
                <div className="muted tiny">
                  Newest from {it.institution.name}: {it.newest ?? 'none yet'}{it.pendingCount ? ` · ${it.pendingCount} pending` : ''}
                  {bank.checking && ' · asking the bank for anything newer…'}
                </div>
                {it.refreshNote && !(it.error && friendlyError(it.refreshNote) === friendlyError(it.error)) && <div className="acc-note">{friendlyError(it.refreshNote)}</div>}
                {it.id === bank.signinId && (!auto || auto.state === 'idle') && <div className="acc-note" role="status">{it.status === 'login_required'
                  ? auto ? 'Tap Reconnect and your Mac signs in for you.' : `Tap Reconnect, then sign in to ${it.institution.name} and enter the code it sends you.`
                  : `${it.institution.name} is connected again. Nothing to do.`}</div>}
                {auto && auto.state !== 'idle' && <div className={`acc-note${auto.state === 'failed' ? ' bad' : ''}`} role="status" style={{ marginTop: 10 }}>{
                  working ? 'Your Mac is signing in to Amex. This takes about a minute, and you can close this panel.'
                    : auto.state === 'signed-in' ? 'Signed in. New transactions can take a few minutes to appear.'
                    : auto.state === 'not-needed' ? 'Amex is already connected, so no sign-in was needed.'
                    : `${auto.why ?? 'The automatic sign-in did not work.'} You can sign in yourself instead.`}</div>}
                <div className="acc-actions">
                  {it.provider !== 'demo' && <button data-reconnect={it.id} className={`btn${it.status === 'login_required' ? ' primary' : ''}`} onClick={() => bank.reconnect(it.id)} disabled={working} title={auto ? 'Your Mac signs in to Amex and enters the emailed code.' : "Sign in again on the bank's own page to refresh the connection. Use this if a card keeps asking you to sign in daily."}><Link2 size={13} /> {working ? 'Signing in…' : 'Reconnect'}</button>}
                  {auto?.state === 'failed' && <button className="btn" onClick={() => bank.openLink(it.id)}>Sign in myself</button>}
                  <button className="btn" onClick={() => bank.syncOne(it.id)} disabled={syncing}><RefreshCw size={13} /> Sync</button>
                  <button className="btn" onClick={() => { if (confirm(`Disconnect ${it.institution.name}? Its ${it.count} transactions will be removed from SpendLens.`)) bank.disconnect(it.id) }}><Trash2 size={13} /> Disconnect</button>
                </div>
              </div>
            )
          })}

          <div className="acc-item">
            <div className="acc-head">
              <UsersThree size={18} />
              <div className="grow">
                <div className="acc-name">Splitwise</div>
                <div className="muted tiny">
                  {sw.connected ? `${sw.name} · ${sw.count ?? 0} expenses · last synced ${ago(sw.lastSync ?? null)}`
                    : swCsv ? `${swCsv.name} · ${swCsv.records.length} expenses from ${swCsv.files} file${swCsv.files === 1 ? '' : 's'} · imported ${ago(swCsv.importedAt)}`
                    : 'Shared expenses, counted at your share'}
                </div>
              </div>
              {sw.connected && <span className={`tag ${sw.status === 'ok' ? 'ok' : 'bad'}`}>{sw.status === 'ok' ? 'Synced' : sw.status === 'unauthorized' ? 'Key rejected' : 'Error'}</span>}
              {!sw.connected && swCsv && <span className="tag ok">Imported</span>}
            </div>
            {sw.error && <div className="acc-err">{sw.error}</div>}
            {swMsg && <div className={`acc-note${swMsg.bad ? ' bad' : ''}`} style={{ marginTop: 10 }} onClick={() => setSwMsg(null)}>{swMsg.text}</div>}

            {(sw.connected || swCsv) && (
              <>
                <p className="muted tiny" style={{ marginTop: 10 }}>
                  Only your share is counted. {stats.covered} bank charge{stats.covered === 1 ? '' : 's'} you split {stats.covered === 1 ? 'is' : 'are'} replaced by {stats.covered === 1 ? 'its' : 'their'} Splitwise share, and settle-ups are treated as transfers.
                </p>
                {stats.unmatchedPaid > 0 && (
                  <div className="acc-note" style={{ marginTop: 10 }}>
                    {stats.unmatchedPaid} expense{stats.unmatchedPaid === 1 ? '' : 's'} you paid had no matching bank charge (same amount within 5 days). They count at your share. If you paid with a connected card and the amounts differ (tip, currency), that charge is also counted in full.
                  </div>
                )}
              </>
            )}

            {sw.connected ? (
              <div className="acc-actions">
                <button className="btn" onClick={() => bank.syncSplitwise()} disabled={syncing}><RefreshCw size={13} /> Sync</button>
                <button className="btn" onClick={() => bank.syncSplitwise(true)} disabled={syncing} title="Fetch everything again from scratch">Full re-sync</button>
                <button className="btn" onClick={() => { if (confirm('Disconnect Splitwise? Its expenses will be removed from SpendLens and the bank charges you split count in full again.')) bank.disconnectSplitwise() }}><Trash2 size={13} /> Disconnect</button>
              </div>
            ) : (
              <>
                {!swCsv && (
                  <div className="acc-setup" style={{ marginTop: 10 }}>
                    <p>Import your Splitwise export so a $100 dinner you split counts as your $50, not $100. This works on the free plan.</p>
                    <ol>
                      <li>On <b>splitwise.com</b>, open a group and choose <b>Export as spreadsheet</b> (CSV). Do it for each group, and for <b>Non-group expenses</b> if you use them.</li>
                      <li>Select all the files below at once. Importing again replaces the previous import.</li>
                    </ol>
                  </div>
                )}
                {pending && (
                  <div className="acc-demo" style={{ marginTop: 10 }}>
                    <div className="qh">Which person is you?</div>
                    <p className="muted tiny">The export lists everyone by name. Your share is read from your column.</p>
                    <div className="acc-actions">
                      <select aria-label="Which person is you" value={pending.me} onChange={e => setPending({ ...pending, me: e.target.value })}>{pending.names.map(n => <option key={n}>{n}</option>)}</select>
                      <button className="btn primary" onClick={() => finish(pending.files, pending.me)}>Import</button>
                      <button className="btn" onClick={() => setPending(null)}>Cancel</button>
                    </div>
                  </div>
                )}
                <div className="acc-actions">
                  <input ref={csvRef} type="file" accept=".csv,text/csv" multiple hidden onChange={e => { const f = e.target.files; if (f?.length) readCsv(f); e.target.value = '' }} />
                  <button className="btn primary" onClick={() => csvRef.current?.click()}><UploadSimple size={13} /> {swCsv ? 'Import again' : 'Import Splitwise CSV'}</button>
                  {swCsv && <button className="btn" onClick={() => { if (confirm('Remove the Splitwise import? The bank charges you split count in full again.')) onSwCsv(null) }}><Trash2 size={13} /> Remove</button>}
                </div>
                {bank.available && !swCsv && (
                  <details style={{ marginTop: 12 }}>
                    <summary className="muted tiny" style={{ cursor: 'pointer' }}>Have Splitwise Pro? Connect with an API key instead</summary>
                    <div className="acc-setup" style={{ marginTop: 10 }}>
                      <p>Splitwise only lets Pro members register an app. If you have Pro: open <b>secure.splitwise.com/apps</b>, register an app and paste its <b>API key</b>. It is stored encrypted on this computer and syncs automatically.</p>
                      <form className="acc-actions" onSubmit={e => { e.preventDefault(); if (swKey.trim()) { bank.connectSplitwise(swKey.trim()); setSwKey('') } }}>
                        <input type="password" autoComplete="off" spellCheck={false} placeholder="Splitwise API key" aria-label="Splitwise API key" value={swKey} onChange={e => setSwKey(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
                        <button className="btn" type="submit" disabled={syncing || !swKey.trim()}><Plug size={13} /> Connect</button>
                      </form>
                    </div>
                  </details>
                )}
              </>
            )}
          </div>

          {bank.available && configured && (
            <button className="btn primary connect" onClick={() => bank.openLink()}><Plug size={14} /> Connect a bank or card</button>
          )}

          {bank.available && !configured && (
            <>
              <div className="acc-setup">
                <h3>Connect your real accounts</h3>
                <p>SpendLens uses <b>Plaid</b> to read transactions from supported banks and cards. Check Plaid's coverage list for your institution (for example American Express in your country). You sign in on the bank's own page; SpendLens never sees your password.</p>
                <ol>
                  <li>Create a free account at <b>dashboard.plaid.com</b> and copy your <code>client_id</code> and <b>Sandbox</b> secret.</li>
                  <li>Add them to <code>.env.local</code>:
                    <pre>{'PLAID_CLIENT_ID=your_client_id\nPLAID_SECRET=your_sandbox_secret\nPLAID_ENV=sandbox'}</pre></li>
                  <li>Restart <code>npm run dev</code>, then come back and tap <b>Connect</b>.</li>
                </ol>
                <p className="muted tiny">Sandbox uses test banks. To link your real accounts, request Production access in the Plaid dashboard and switch <code>PLAID_ENV=production</code>.</p>
              </div>
              <div className="acc-demo">
                <div className="qh">Just want to see it work?</div>
                <p className="muted tiny">Add a simulated bank or card. The data is fake and clearly labelled, but it syncs like the real thing.</p>
                <div className="acc-actions">
                  <button className="btn" onClick={() => bank.addDemo('bank')} disabled={syncing}><Landmark size={13} /> Demo bank</button>
                  <button className="btn" onClick={() => bank.addDemo('card')} disabled={syncing}><CreditCard size={13} /> Demo card</button>
                </div>
              </div>
            </>
          )}
        </div>
      </aside>
    </>
  )
}

/** Plaid's raw error text, in words a person understands. */
function friendlyError(msg: string): string {
  if (/login details|user login is required|ITEM_LOGIN_REQUIRED|update mode/i.test(msg)) return 'This bank needs you to sign in again (your password or security check changed). Use Reconnect to fix it; nothing new syncs until then.'
  if (/rate limit|RATE_LIMIT/i.test(msg)) return 'The bank asked us to slow down. Syncing will try again shortly.'
  if (/institution.*(down|not responding)|INSTITUTION_(DOWN|NOT_RESPONDING)/i.test(msg)) return 'The bank is not responding right now. Syncing will try again later.'
  return msg
}
