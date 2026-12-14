import { useEffect, useState } from 'react'
import { agoIso, markets, type MarketsStatus } from './lib/markets/api'
import Recipients from './markets/Recipients'
import { LockSettings } from './Lock'

/** Settings: the Face ID lock, and for the background services: who gets signal emails, and whether the scanner and mail server are healthy. */
export default function Admin() {
  const [status, setStatus] = useState<MarketsStatus | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => { markets.status().then(setStatus).catch(e => setErr((e as Error).message)) }, [])
  if (err) return <div className="inv-empty"><h2>Admin is not available</h2><p>{err}</p></div>
  return (
    <div className="mk">
      <div className="inv-head"><div><div className="eyebrow">Admin</div><h1>Security, alerts and background jobs</h1></div></div>
      <LockSettings />
      <Recipients />
      <div className="card">
        <h3>Status</h3>
        <p className="sub">The scanner checks the watchlist and sends the emails.</p>
        <div className="stats">
          <div className="stat"><span>Mail server</span><b className={status?.mail.configured ? 'up' : 'down'}>{status == null ? '…' : status.mail.configured ? 'Configured' : 'Not set up'}</b><small>SMTP in .env.local</small></div>
          <div className="stat"><span>Scanner</span><b>{status == null ? '…' : status.scanner.scanning ? 'Scanning' : 'Idle'}</b><small>every {status?.scanner.intervalMin ?? 15} min · {status?.scanner.timeframes.join(', ') ?? '1d'}</small></div>
          <div className="stat"><span>Last pass</span><b>{status?.scanner.last ? agoIso(status.scanner.last.at) : 'Not yet'}</b><small>{status?.scanner.last ? `${status.scanner.last.scanned} scanned, ${status.scanner.last.alerts} alerts` : 'since the server started'}</small></div>
          <div className="stat"><span>Watchlist</span><b>{status?.watchlist ?? '…'}</b></div>
        </div>
      </div>
    </div>
  )
}
