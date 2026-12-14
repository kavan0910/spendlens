import { useCallback, useEffect, useMemo, useState } from 'react'
import { invest } from './bank'
import type { InvestPayload, Position, QuotesPayload } from './invest'
import { adjustSplits, type PricePoint, type Split } from './risk'
import type { Headline } from './sentiment'

/** Portfolio data from the server (reloads after a Link flow, and on demand). */
export function useInvest(linkVersion: number) {
  const [data, setData] = useState<InvestPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const load = useCallback(async (force = false) => {
    setLoading(true)
    try { setData(force ? await invest.refresh() : await invest.get()); setError('') }
    catch (e) { setError((e as Error).message) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load, linkVersion])
  return { data, loading, error, reload: () => load(true) }
}

export interface MarketData {
  news: Record<string, Headline[]>                 // by ticker (or name)
  history: Record<string, PricePoint[]>        // split-adjusted
  splits: Record<string, Split[]>              // apparent splits we corrected for
  bench: PricePoint[] | null
  historyReason: string | null
  loading: boolean
}
export const keyOf = (p: Pick<Position, 'ticker' | 'name'>) => p.ticker ?? p.name

/** News for the biggest holdings, plus price history when a market-data key is configured. */
export function useMarket(pos: Position[], historyAvailable: boolean): MarketData {
  const [news, setNews] = useState<Record<string, Headline[]>>({})
  const [history, setHistory] = useState<Record<string, PricePoint[]>>({})
  const [splits, setSplits] = useState<Record<string, Split[]>>({})
  const [bench, setBench] = useState<PricePoint[] | null>(null)
  const [historyReason, setReason] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const targets = useMemo(() => {
    const m = new Map<string, Position>()
    // options have no price history under their contract code (and would waste a scarce free-tier request)
    for (const p of pos) if (!p.isCash && p.type !== 'derivative') { const k = keyOf(p); const e = m.get(k); if (!e || p.value > e.value) m.set(k, p) }
    return [...m.values()].sort((a, b) => b.value - a.value).slice(0, 10)
  }, [pos])
  const sig = targets.map(t => `${keyOf(t)}|${t.name}|${t.mic ?? ''}`).join(';') + `|${historyAvailable}`

  useEffect(() => {
    let dead = false
    if (!targets.length) return
    setLoading(true)
    ;(async () => {
      await Promise.all(targets.map(async t => {
        try { const r = await invest.news(t.ticker ?? '', t.name); if (!dead) setNews(prev => ({ ...prev, [keyOf(t)]: r.headlines })) } catch { /* no news for this one */ }
      }))
      if (historyAvailable && !dead) {
        // Sequential and small: the free plan allows 5 requests a minute. If we hit that, wait it out once instead of giving up.
        const jobs = [...targets.filter(x => x.ticker).slice(0, 4).map(t => ({ key: keyOf(t), ticker: t.ticker!, mic: t.mic })), { key: '__bench', ticker: 'SPY', mic: null as string | null }]
        for (const j of jobs) {
          let r = await invest.history(j.ticker, j.mic).catch(() => null)
          if (r && !r.available && r.reason === 'rate_limited') {
            if (!dead) setReason('rate_limited')
            await new Promise(res => setTimeout(res, 65_000))
            if (dead) return
            r = await invest.history(j.ticker, j.mic).catch(() => null)
          }
          if (dead) return
          if (r?.available) {
            const adj = adjustSplits(r.points)
            if (j.key === '__bench') setBench(adj.points)
            else { setHistory(prev => ({ ...prev, [j.key]: adj.points })); if (adj.splits.length) setSplits(prev => ({ ...prev, [j.key]: adj.splits })) }
            setReason(null)
          } else if (r) setReason(r.reason)
        }
      }
      if (!dead) setLoading(false)
    })()
    return () => { dead = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig])

  return { news, history, splits, bench, historyReason, loading }
}


/** Market quotes for the holdings, refreshed every minute while the tab is visible. */
export function useQuotes(pos: Position[], active: boolean) {
  const [data, setData] = useState<QuotesPayload | null>(null)
  const [fx, setFx] = useState<Record<string, number>>({})   // "USD>CAD" -> ECB reference rate
  const [updated, setUpdated] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)

  const targets = useMemo(() => {
    const m = new Map<string, Position>()
    for (const p of pos) if (!p.isCash && !p.residual && p.type !== 'derivative' && p.ticker) { const e = m.get(p.ticker); if (!e || p.value > e.value) m.set(p.ticker, p) }
    return [...m.values()].sort((a, b) => b.value - a.value).slice(0, 15)
  }, [pos])
  const sig = targets.map(t => `${t.ticker}:${t.mic ?? ''}:${t.currency}`).join(',')

  const load = useCallback(async () => {
    if (!sig) return
    setBusy(true)
    try {
      const d = await invest.quotes(sig.split(','))
      setData(d); setUpdated(Date.now())
      const pairs = new Set<string>()
      for (const t of targets) { const r = d.quotes[t.ticker!]; if (r?.ok && r.quote.currency !== t.currency) pairs.add(`${r.quote.currency}>${t.currency}`) }
      for (const pr of pairs) { const [f, to] = pr.split('>'); invest.fx(f, to).then(x => setFx(prev => ({ ...prev, [pr]: x.rate }))).catch(() => { /* quotes in a foreign currency are skipped until a rate exists */ }) }
    } catch { /* keep showing the last good data */ }
    finally { setBusy(false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig])

  useEffect(() => {
    if (!active) return
    load()
    const t = setInterval(() => { if (document.visibilityState === 'visible') load() }, 60_000)
    return () => clearInterval(t)
  }, [active, load])

  return { data, fx, updated, busy, refresh: load }
}


/** Market exchange rates ("USD>CAD") for the currency pairs a set of investment accounts needs, from the ECB reference service. */
export function useRates(pairs: string[]) {
  const [rates, setRates] = useState<Record<string, number>>({})
  const key = pairs.join(',')
  useEffect(() => {
    for (const p of key ? key.split(',') : []) { const [f, t] = p.split('>'); invest.fx(f, t).then(r => setRates(prev => (prev[p] === r.rate ? prev : { ...prev, [p]: r.rate }))).catch(() => { /* offline: no automatic fix, manual rates still work */ }) }
  }, [key])
  return rates
}
