import { useEffect, useRef, useState } from 'react'

/** A figure that reconciles: on first show it counts up from zero; when the value changes
 *  (another month, a sync) it moves from the figure on screen to the new one, so the change is visible. */
export default function CountUp({ value, ms = 1100 }: { value: string; ms?: number }) {
  const [shown, setShown] = useState(value)
  const from = useRef<number | null>(null) // the number currently on screen
  useEffect(() => {
    const m = value.match(/-?[\d,]*\.?\d+/)
    const target = m ? parseFloat(m[0].replace(/,/g, '')) : NaN
    if (!m || !isFinite(target) || matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(value); from.current = target; return }
    const decimals = m[0].includes('.') ? m[0].split('.')[1].length : 0
    // count from zero only during the first entrance of the visit; later mounts show the figure as it is
    const start = from.current ?? (document.documentElement.classList.contains('entered') ? target : 0)
    if (start === target) { setShown(value); from.current = target; return }
    const dur = from.current == null ? ms : Math.min(ms, 700)
    let raf = 0; const t0 = performance.now()
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3)
      const v = start + (target - start) * e
      from.current = v
      setShown(value.replace(m[0], Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })).replace(/^(-?)/, v < 0 && !value.startsWith('-') && !/[−-]/.test(value) ? '-' : '$1'))
      if (k < 1) raf = requestAnimationFrame(tick)
      else { from.current = target; setShown(value) }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value, ms])
  return <>{shown}</>
}
