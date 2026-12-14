import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowSquareOut, ArrowsIn, ArrowsOut, Bell, BellSlash } from '@phosphor-icons/react'
import { CHART_PRESETS, markets, px, type CandleSeries, type ChartPreset } from '../lib/markets/api'
import { DEFAULT_EMPEROR_SETTINGS, MA_COLORS, MA_TITLES, MA_TYPES, SIX_EMA_COLORS, SIX_EMA_LENGTHS, SIX_EMA_TITLES, type EmperorSettings, type MaType, type Signal } from '../lib/markets/indicators'
import EmperorChart from './EmperorChart'

const GROUPS = ['Intraday', 'Daily', 'Weekly'] as const

export default function Charts({ symbol: initial, hourlyAlerts, onSymbol }: { symbol: string; hourlyAlerts: boolean; onSymbol: (s: string) => void }) {
  const [query, setQuery] = useState(initial)
  const [preset, setPreset] = useState<ChartPreset>(CHART_PRESETS.find(p => p.id === '3y')!)
  const [series, setSeries] = useState<CandleSeries | null>(null)
  const [signals, setSignals] = useState<Signal[]>([])
  const [settings, setSettings] = useState<EmperorSettings>(DEFAULT_EMPEROR_SETTINGS)
  const [showEmperor, setShowEmperor] = useState(true)
  const [showSix, setShowSix] = useState(true)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [full, setFull] = useState(false)
  const [notify, setNotify] = useState(false)
  const [notifyBusy, setNotifyBusy] = useState(false)

  const load = useCallback(async (raw: string, p: ChartPreset) => {
    const s = raw.trim().toUpperCase()
    if (!s) return
    setLoading(true); setErr('')
    try { setSeries(await markets.candles(s, p.id)); onSymbol(s) } catch (e) { setErr((e as Error).message); setSeries(null) } finally { setLoading(false) }
  }, [onSymbol])

  // open straight on the symbol you arrived with (Watchlist, Signals and Top ranks deep link here)
  useEffect(() => { if (initial) { setQuery(initial); void load(initial, preset) } }, [initial]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!full) return; const k = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false); addEventListener('keydown', k); return () => removeEventListener('keydown', k) }, [full])
  useEffect(() => {
    if (!series) return
    markets.subscriptions().then(r => setNotify(r.subscriptions.some(s => s.symbol.toUpperCase() === series.symbol && s.timeframe === '1h'))).catch(() => {})
  }, [series?.symbol]) // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (p: ChartPreset) => { setPreset(p); if (series) void load(series.symbol, p) }
  const toggleNotify = async () => {
    if (!series) return
    const on = !notify
    setNotifyBusy(true)
    try {
      if (on && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission()
      await markets.subscribe(series.symbol, '1h', on)
      setNotify(on)
    } catch (e) { setErr((e as Error).message) } finally { setNotifyBusy(false) }
  }

  const last = signals.length ? signals[signals.length - 1] : null
  const lastClose = series?.candles[series.candles.length - 1]?.close
  const tvUrl = series ? `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(series.symbol)}` : ''
  const setLen = (i: number, v: number) => setSettings(s => { const lengths = [...s.lengths]; lengths[i] = Math.max(1, v || 1); return { ...s, lengths } })
  const toggleMa = (i: number) => setSettings(s => { const enabled = [...s.enabled]; enabled[i] = !enabled[i]; return { ...s, enabled } })
  const chart = useMemo(() => series && (
    <EmperorChart candles={series.candles} settings={settings} onSignals={setSignals} showEmperor={showEmperor} showSixEma={showSix} extendedHours={'extended' in preset && preset.extended} height={full ? '100%' : 520} />
  ), [series, settings, showEmperor, showSix, preset, full])

  return (
    <div className="mk-stack">
      <div className="card">
        <div className="mk-head">
          <div><h3>MA Emperor chart</h3><p className="sub">Candles from Yahoo Finance. <b>P</b> (buy) marks MA2 crossing above MA3, <b>N</b> (sell) the reverse. Defaults: EMA 13 and EMA 21.</p></div>
          {series && <a className="btn" href={tvUrl} target="_blank" rel="noreferrer"><ArrowSquareOut size={15} /> TradingView</a>}
        </div>
        <form className="tools" onSubmit={e => { e.preventDefault(); void load(query, preset) }}>
          <input type="text" value={query} onChange={e => setQuery(e.target.value)} placeholder="AXON, NVDA, SHOP.TO…" aria-label="Ticker" autoCapitalize="characters" spellCheck={false} />
          <button className="btn primary" type="submit" disabled={loading || !query.trim()}>{loading ? 'Loading…' : 'Load chart'}</button>
        </form>
        <div className="mk-presets">
          {GROUPS.map(g => (
            <div key={g} className="mk-pgroup"><span className="tiny muted">{g}</span>
              <div className="seg">{CHART_PRESETS.filter(p => p.group === g).map(p => (
                <button key={p.id} className={preset.id === p.id ? 'on' : ''} onClick={() => pick(p)} title={`${p.range} range, ${p.bar} candles`}>{p.range} · {p.bar}</button>
              ))}</div>
            </div>
          ))}
        </div>
        {err && <p className="act-err" role="alert">{err}</p>}
      </div>

      {series && (
        <>
          <div className="stats card">
            <div className="stat"><span>Symbol</span><b>{series.symbol}</b><small>{series.yahooSymbol} · {series.currency}</small></div>
            <div className="stat"><span>Last price</span><b>{px(lastClose, series.currency)}</b></div>
            <div className="stat"><span>Latest signal</span><b className={last ? (last.type === 'buy' ? 'up' : 'down') : undefined}>{last ? (last.type === 'buy' ? 'Buy (P)' : 'Sell (N)') : 'None'}</b>{last && <small>{new Date(last.time * 1000).toLocaleDateString()}</small>}</div>
            <div className="stat"><span>Crossovers in view</span><b>{signals.length}</b></div>
          </div>

          <div className="mk-chartgrid">
            <div className="card">
              <div className="mk-head">
                <div><h3>{series.symbol}</h3><p className="sub">{settings.type.replace(/_/g, ' ')} ribbon · {preset.range} range · {preset.bar} bars{'extended' in preset && preset.extended ? ' · incl. pre/post-market' : ''}</p></div>
                <div className="mk-actions">
                  {preset.bar === 'Hourly' && hourlyAlerts && (
                    <button className={`btn${notify ? ' primary' : ''}`} onClick={() => void toggleNotify()} disabled={notifyBusy} aria-pressed={notify}
                      title={notify ? `1-hour alerts are on for ${series.symbol}` : `Email me when ${series.symbol} prints a 1-hour signal`}>
                      {notify ? <Bell size={15} /> : <BellSlash size={15} />} {notify ? 'Hourly alerts on' : 'Notify on 1h signals'}
                    </button>
                  )}
                  <button className="btn" onClick={() => setFull(true)}><ArrowsOut size={15} /> Fullscreen</button>
                </div>
              </div>
              {!full && chart}
              <h4 className="mk-sub">Signal history</h4>
              {signals.length === 0 ? <p className="muted">No MA2/MA3 crossovers in this range.</p> : (
                <ul className="mk-hist">{[...signals].reverse().map(s => (
                  <li key={`${s.type}-${s.time}`}><span className={`mk-badge ${s.type}`}>{s.type === 'buy' ? 'P' : 'N'}</span><b className={s.type === 'buy' ? 'up' : 'down'}>{s.type === 'buy' ? 'Buy' : 'Sell'}</b><span className="num">{px(s.price, series.currency)}</span><span className="muted tiny">{new Date(s.time * 1000).toLocaleDateString()}</span></li>
                ))}</ul>
              )}
            </div>

            <div className="card">
              <h3>Indicators</h3>
              <label className="switch mk-row"><input type="checkbox" checked={showEmperor} onChange={() => setShowEmperor(v => !v)} /> MA Emperor <span className="tiny muted">ribbon + P/N signals</span></label>
              <label className="switch mk-row"><input type="checkbox" checked={showSix} onChange={() => setShowSix(v => !v)} /> 6 EMA Emperor</label>
              {showSix && <div className="key">{SIX_EMA_LENGTHS.map((l, i) => <span key={l}><i className="dot-sw" style={{ background: SIX_EMA_COLORS[i], display: 'inline-block', marginRight: 6 }} />{SIX_EMA_TITLES[i]} {l}</span>)}</div>}
              <div className={showEmperor ? undefined : 'mk-dim'}>
                <label className="mk-field"><span className="tiny muted">MA type</span>
                  <select value={settings.type} onChange={e => setSettings(s => ({ ...s, type: e.target.value as MaType }))}>{MA_TYPES.map(t => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}</select>
                </label>
                <div className="mk-mas">{settings.lengths.map((len, i) => (
                  <div key={i} className="mk-ma">
                    <input type="checkbox" checked={settings.enabled[i]} onChange={() => toggleMa(i)} aria-label={`Show ${MA_TITLES[i]}`} />
                    <i className="dot-sw" style={{ background: MA_COLORS[i] }} />
                    <span className="tiny">{MA_TITLES[i]}</span>
                    <input type="number" min={1} value={len} onChange={e => setLen(i, Number(e.target.value))} aria-label={`${MA_TITLES[i]} length`} />
                    {(i === 1 || i === 2) && <span className="tiny muted">signal</span>}
                  </div>
                ))}</div>
                {settings.type === 'Gaussian' && <label className="mk-field"><span className="tiny muted">Gaussian poles</span><input type="number" min={1} max={14} value={settings.gaussPoles} onChange={e => setSettings(s => ({ ...s, gaussPoles: Math.max(1, Math.min(14, Number(e.target.value) || 1)) }))} /></label>}
                <button className="btn" onClick={() => setSettings(DEFAULT_EMPEROR_SETTINGS)}>Reset to defaults</button>
              </div>
              <p className="chart-note">Changing lengths here only changes this chart. Email alerts always use the default EMA 13 / EMA 21 cross.</p>
            </div>
          </div>
        </>
      )}
      {loading && !series && <p className="muted">Loading candles…</p>}

      {full && series && (
        <div className="mk-full" role="dialog" aria-label={`${series.symbol} chart, fullscreen`}>
          <div className="mk-fullbar">
            <b>{series.symbol}</b><span className="muted">{series.currency}</span>
            <div className="seg" style={{ margin: 0 }}>{CHART_PRESETS.map(p => <button key={p.id} className={preset.id === p.id ? 'on' : ''} onClick={() => pick(p)} title={`${p.range} · ${p.bar}`}>{p.range}{p.bar === 'Weekly' ? 'w' : p.bar === 'Hourly' ? ' 1h' : p.bar === 'Daily' ? '' : ` ${p.bar}`}</button>)}</div>
            <button className="btn" onClick={() => setFull(false)}><ArrowsIn size={15} /> Exit</button>
          </div>
          <div className="mk-fullchart">{chart}</div>
        </div>
      )}
    </div>
  )
}
