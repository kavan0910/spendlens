import { useEffect, useRef } from 'react'
import { ColorType, CrosshairMode, LineStyle, createChart, type IChartApi, type ISeriesApi, type Time, type UTCTimestamp } from 'lightweight-charts'
import type { Candle } from '../lib/markets/api'
import { computeEmperor, computeSixEma, type EmperorSettings, type Signal } from '../lib/markets/indicators'

// axis and grid colours follow the active SpendLens theme
function theme() {
  const css = getComputedStyle(document.documentElement)
  const v = (n: string, d: string) => css.getPropertyValue(n).trim() || d
  return { text: v('--muted', '#a9b5a6'), grid: v('--s3', '#213528'), border: v('--line', '#2a4332'), up: v('--good', '#5fc48d'), down: v('--bad', '#ff7a66') }
}

// US regular session in Eastern time (09:30 to 16:00): a bar opening outside it is pre-market or after-hours
const ET = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false })
function regularSession(sec: number) {
  const p = ET.formatToParts(new Date(sec * 1000))
  const mins = (Number(p.find(x => x.type === 'hour')?.value || 0) % 24) * 60 + Number(p.find(x => x.type === 'minute')?.value || 0)
  return mins >= 570 && mins < 960
}

/**
 * Candlestick chart (TradingView's lightweight-charts) with the MA Emperor ribbon and P / N buy-sell markers.
 * P = MA2 crosses above MA3, N = MA2 crosses below MA3.
 */
export default function EmperorChart({ candles, settings, height = 520, onSignals, showEmperor = true, showSixEma = false, extendedHours = false }: {
  candles: Candle[]; settings: EmperorSettings; height?: number | string; onSignals?: (s: Signal[]) => void
  showEmperor?: boolean; showSixEma?: boolean; extendedHours?: boolean
}) {
  const box = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const lines = useRef<ISeriesApi<'Line'>[]>([])
  const cb = useRef(onSignals)
  cb.current = onSignals

  useEffect(() => {
    if (!box.current) return
    const t = theme()
    const chart = createChart(box.current, {
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: t.text, fontFamily: 'inherit', fontSize: 12 },
      grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
      rightPriceScale: { borderColor: t.border },
      timeScale: { borderColor: t.border, timeVisible: true, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
      autoSize: true,
    })
    const series = chart.addCandlestickSeries({ upColor: t.up, downColor: t.down, borderUpColor: t.up, borderDownColor: t.down, wickUpColor: t.up, wickDownColor: t.down })
    const retheme = () => {
      const n = theme()
      chart.applyOptions({ layout: { textColor: n.text }, grid: { vertLines: { color: n.grid }, horzLines: { color: n.grid } }, rightPriceScale: { borderColor: n.border }, timeScale: { borderColor: n.border } })
      series.applyOptions({ upColor: n.up, downColor: n.down, borderUpColor: n.up, borderDownColor: n.down, wickUpColor: n.up, wickDownColor: n.down })
    }
    const obs = new MutationObserver(retheme)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    chartRef.current = chart
    candleRef.current = series
    return () => { obs.disconnect(); chart.remove(); chartRef.current = null; candleRef.current = null; lines.current = [] }
  }, [])

  useEffect(() => {
    const chart = chartRef.current, series = candleRef.current
    if (!chart || !series || candles.length === 0) return
    series.setData(candles.map(c => {
      const p = { time: c.time as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close }
      if (extendedHours && !regularSession(c.time)) {   // fade pre/post-market candles
        const t = theme(), color = `${c.close >= c.open ? t.up : t.down}80`
        return { ...p, color, borderColor: color, wickColor: color }
      }
      return p
    }))

    const { lines: ribbon, signals } = computeEmperor(candles, settings)
    const draw = [...(showEmperor ? ribbon.filter(l => l.enabled) : []), ...(showSixEma ? computeSixEma(candles) : [])]
    lines.current.forEach(s => chart.removeSeries(s))
    lines.current = draw.map(l => {
      const s = chart.addLineSeries({ color: l.color, lineWidth: 2, lineStyle: LineStyle.Solid, priceLineVisible: false, lastValueVisible: false })
      s.setData(l.values.map((value, i) => ({ time: candles[i].time as UTCTimestamp, value })).filter((p): p is { time: UTCTimestamp; value: number } => p.value != null))
      return s
    })
    series.setMarkers((showEmperor ? signals : []).map(s => ({
      time: s.time as Time, position: s.type === 'buy' ? 'belowBar' : 'aboveBar', color: s.type === 'buy' ? theme().up : theme().down,
      shape: s.type === 'buy' ? 'arrowUp' : 'arrowDown', text: s.type === 'buy' ? 'P' : 'N', size: 2,
    })))
    // two years of hourly bars is unreadable fitted to screen: open on the last ~220 bars and let the user scroll back
    if (extendedHours && candles.length > 220) chart.timeScale().setVisibleLogicalRange({ from: candles.length - 220, to: candles.length + 2 })
    else chart.timeScale().fitContent()
    cb.current?.(signals)
  }, [candles, settings, showEmperor, showSixEma, extendedHours])

  return <div ref={box} style={{ width: '100%', height }} />
}
