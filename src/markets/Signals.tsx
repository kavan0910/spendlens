import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowsClockwise, Bell, EnvelopeSimple } from '@phosphor-icons/react'
import { agoIso, markets, px, when, type MarketsStatus, type ScanResult } from '../lib/markets/api'

const TF: Record<string, { label: string; bar: string; fresh: number; copy: string }> = {
  '1d': { label: 'Daily', bar: 'daily', fresh: 4 * 86400, copy: 'Every watchlist symbol runs through the MA Emperor indicator on daily bars. A buy fires when EMA 13 crosses above EMA 21, a sell when it crosses below. Fresh crossovers are emailed.' },
  '1h': { label: '1-Hour', bar: '1-hour', fresh: 8 * 3600, copy: 'The same crossover on 1-hour bars: faster and noisier, and only counted once the hourly bar has closed. Emailed only for symbols you switched on in Charts.' },
}
const NOTIFIED = 'spendlens_signal_notified'
const read = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(NOTIFIED) || '{}') } catch { return {} } }

export default function Signals({ status, onOpen }: { status: MarketsStatus | null; onOpen: (symbol: string, tf: string) => void }) {
  const tfs = status?.scanner.timeframes.length ? status.scanner.timeframes : ['1d']
  const [tf, setTf] = useState(tfs[0])
  const [data, setData] = useState<{ scannedAt: string | null; results: ScanResult[]; scanning: boolean } | null>(null)
  const [filter, setFilter] = useState<'all' | 'buy' | 'sell'>('all')
  const [perm, setPerm] = useState<NotificationPermission | 'unsupported'>('Notification' in window ? Notification.permission : 'unsupported')
  const [err, setErr] = useState('')
  const timer = useRef<number | undefined>(undefined)
  const info = TF[tf] ?? TF['1d']

  const load = useCallback(async () => {
    try { setData(await markets.signals(tf)); setErr('') } catch (e) { setErr((e as Error).message) }
  }, [tf])
  useEffect(() => { setData(null); void load() }, [load])
  // while a server scan runs, poll until it finishes
  useEffect(() => {
    if (!data?.scanning) return
    timer.current = window.setTimeout(() => void load(), 3000)
    return () => clearTimeout(timer.current)
  }, [data, load])

  // browser notification for a fresh buy while this tab is open (the email is sent by the server either way)
  useEffect(() => {
    if (perm !== 'granted' || !data) return
    const seen = read(); let changed = false
    for (const r of data.results) {
      const s = r.lastSignal
      if (!s || s.type !== 'buy' || Date.now() / 1000 - s.time > info.fresh || seen[`${r.symbol}:${tf}`] === s.time) continue
      try { new Notification(`Buy ${r.symbol} · ${info.label}`, { body: `MA13 crossed above MA21 at ${px(s.price, r.currency)} on the ${info.bar} chart.`, tag: `emperor-${r.symbol}-${tf}` }) } catch { /* unsupported */ }
      seen[`${r.symbol}:${tf}`] = s.time; changed = true
    }
    if (changed) try { localStorage.setItem(NOTIFIED, JSON.stringify(seen)) } catch { /* storage unavailable */ }
  }, [data, perm, tf, info])

  const rescan = async () => { try { await markets.scan(tf); setData(d => d && { ...d, scanning: true }); setTimeout(() => void load(), 1500) } catch (e) { setErr((e as Error).message) } }
  const enable = async () => setPerm(await Notification.requestPermission())

  const results = data?.results ?? []
  const buys = results.filter(r => r.lastSignal?.type === 'buy').length
  const sells = results.filter(r => r.lastSignal?.type === 'sell').length
  const rows = [...results].sort((a, b) => (b.lastSignal?.time ?? 0) - (a.lastSignal?.time ?? 0)).filter(r => filter === 'all' || r.lastSignal?.type === filter)

  return (
    <div className="mk-stack">
      <div className="card">
        <div className="mk-head">
          <div><h3>Signals</h3><p className="sub">{info.copy}</p></div>
          <div className="mk-actions">
            {perm !== 'unsupported' && perm !== 'granted' && <button className="btn" onClick={() => void enable()} disabled={perm === 'denied'}><Bell size={15} /> {perm === 'denied' ? 'Notifications blocked' : 'Browser alerts'}</button>}
            <button className="btn" onClick={() => void rescan()} disabled={!!data?.scanning}><ArrowsClockwise size={15} className={data?.scanning ? 'spin' : undefined} /> {data?.scanning ? 'Scanning…' : 'Rescan now'}</button>
          </div>
        </div>
        {tfs.length > 1 && <div className="seg">{tfs.map(t => <button key={t} className={t === tf ? 'on' : ''} onClick={() => setTf(t)}>{TF[t]?.label ?? t}</button>)}</div>}
        <div className="stats">
          <div className="stat"><span>Watchlist</span><b>{status?.watchlist ?? results.length}</b></div>
          <div className="stat"><span>Buy signals</span><b className="up">{buys}</b></div>
          <div className="stat"><span>Sell signals</span><b className="down">{sells}</b></div>
          <div className="stat"><span>Last scan</span><b>{agoIso(data?.scannedAt ?? null)}</b><small>every {status?.scanner.intervalMin ?? 15} min</small></div>
        </div>
        <p className="mk-mail">
          <EnvelopeSimple size={15} />
          {status == null ? 'Checking email…' : status.mail.configured
            ? `Email alerts are on for ${status.mail.recipients} ${status.mail.recipients === 1 ? 'address' : 'addresses'}. Each crossover is sent once. Manage recipients in Admin.`
            : 'Email alerts are off: set SMTP_HOST, SMTP_USER, SMTP_PASS and ALERT_EMAIL_TO in .env.local.'}
        </p>
        {err && <p className="act-err" role="alert">{err}</p>}
      </div>

      <div className="card">
        <div className="mk-head">
          <div><h3>{info.label} signal feed</h3><p className="sub">Most recent crossover first. Tap a row to open its chart.</p></div>
          <div className="seg" style={{ margin: 0 }}>{(['all', 'buy', 'sell'] as const).map(f => <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f} · {f === 'all' ? results.length : f === 'buy' ? buys : sells}</button>)}</div>
        </div>
        {data == null ? <p className="muted">Loading…</p> : results.length === 0 ? <p className="muted">No scan results yet. Add tickers to the watchlist, then rescan.</p> : rows.length === 0 ? <p className="muted">No {filter} signals in this feed.</p> : (
          <ul className="mk-feed">{rows.map(r => {
            const s = r.lastSignal
            return (
              <li key={r.symbol}><button onClick={() => onOpen(r.symbol, tf)}>
                <b>{r.symbol}</b>
                {r.error ? <span className="tag warn">{r.error}</span> : s ? <span className={`tag ${s.type === 'buy' ? 'mk-buy' : 'mk-sell'}`}>{s.type === 'buy' ? 'BUY · P' : 'SELL · N'}</span> : <span className="tag">No signal</span>}
                <span className="mk-grow" />
                {s ? <span className="r"><span className="num">{px(s.price, r.currency)}</span><small className="muted">{when(s.time)}</small></span> : <span className="muted num">{r.lastPrice ? px(r.lastPrice, r.currency) : '–'}</span>}
              </button></li>
            )
          })}</ul>
        )}
      </div>
    </div>
  )
}
