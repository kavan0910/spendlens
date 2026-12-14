import type { CSSProperties } from 'react'
import { fmtMonth } from './lib/analytics'

export default function Tip({ active, payload, label, fmt }: any) {
  if (!active || !payload?.length) return null
  return (
    <div className="tip">
      {label !== undefined && <div className="tip-title">{/^\d{4}-\d{2}$/.test(String(label)) ? fmtMonth(label, true) : label}</div>}
      {payload.filter((p: any) => p.value).map((p: any) => (
        <div className="tip-row" key={p.name}>
          <span className="tip-name lg" style={{ '--c': p.color || p.payload?.fill } as CSSProperties}>{p.name}</span>
          <b className="tip-val">{fmt(p.value)}</b>
        </div>
      ))}
    </div>
  )
}
