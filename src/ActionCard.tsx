import { Check, ArrowUUpLeft as Undo2, MagicWand as Wand2, X } from '@phosphor-icons/react'
import { previewAction, type ActionItem, type Data } from './lib/actions'
import { catColor } from './lib/categorize'

const KIND_LABEL = { expense: 'counts as spending', income: 'counts as income', saving: 'counts as saved', transfer: 'ignored in totals' } as const

/** An action the AI proposed. Shows exactly what would change and waits for the user to approve it. */
export default function ActionCard({ item, data, fmt, onApply, onDismiss, onUndo }: {
  item: ActionItem; data: Data; fmt: (n: number) => string
  onApply: () => void; onDismiss: () => void; onUndo: () => void
}) {
  const done = item.status !== 'pending'
  const p = done ? null : previewAction(item.call, data)
  const shown = p?.matched.slice(0, 4) ?? []

  return (
    <div className={`act ${item.status}`}>
      <div className="act-head">
        <span className="act-ic">{item.status === 'applied' ? <Check size={14} /> : <Wand2 size={14} />}</span>
        <b className="act-title">{item.status === 'applied' ? item.summary ?? item.title : p?.title ?? item.title}</b>
      </div>

      {p && !p.ok && <div className="act-err">{p.error}</div>}

      {p?.ok && (
        <>
          {p.newCategory && (
            <div className="act-new"><i className="dot-sw" style={{ background: p.newCategory.color }} />New category “{p.newCategory.name}” · <span>{KIND_LABEL[p.newCategory.kind]}</span></div>
          )}
          {p.matched.length > 0 && (
            <>
              <div className="act-meta">{p.matched.length} transaction{p.matched.length === 1 ? '' : 's'} · {fmt(p.total)} total</div>
              <ul className="act-list">
                {shown.map(t => (
                  <li key={t.id}>
                    <span className="act-d">{t.date.slice(5)}</span>
                    <span className="act-desc">{t.description}</span>
                    <span className="act-cat" style={{ color: catColor(t.category) }}>{t.category}</span>
                    <span className="act-amt">{t.amount < 0 ? '−' : '+'}{fmt(Math.abs(t.amount))}</span>
                  </li>
                ))}
              </ul>
              {p.matched.length > shown.length && <div className="act-more">+ {p.matched.length - shown.length} more</div>}
            </>
          )}
          {p.note && <div className="act-note">{p.note}</div>}
        </>
      )}

      <div className="act-btns">
        {item.status === 'pending' && <>
          <button className="btn primary" disabled={!p?.ok} onClick={onApply}><Check size={13} /> Apply</button>
          <button className="btn" onClick={onDismiss}><X size={13} /> Dismiss</button>
        </>}
        {item.status === 'applied' && <>
          <span className="act-state ok">Applied</span>
          <button className="btn" onClick={onUndo}><Undo2 size={13} /> Undo</button>
        </>}
        {item.status === 'dismissed' && <span className="act-state">Dismissed</span>}
        {item.status === 'undone' && <span className="act-state">Applied, then undone</span>}
      </div>
    </div>
  )
}
