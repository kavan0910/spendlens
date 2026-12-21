import { useEffect, useRef, useState } from 'react'
import { Camera, Plus, Receipt, Trash as Trash2, X } from '@phosphor-icons/react'
import { billImage, scanBill, type Bill, type BillItem } from './lib/bills'
import { money } from './lib/store'
import type { Txn } from './lib/types'
import { amt } from './lib/privacy'

const cents = (c: string) => { try { const f = new Intl.NumberFormat(undefined, { style: 'currency', currency: c }); return (n: number) => amt(f.format(n)) } catch { return (n: number) => amt(n.toFixed(2)) } }

/**
 * Attach a bill photo to a transaction and keep the list of items bought.
 * A bill is only a record: it never changes the transaction, any total or any balance.
 */
export default function Bills({ txn, bill, apiKey, currency, onSave, onClose }: {
  txn: Txn; bill?: Bill; apiKey: string; currency: string
  onSave: (b: Bill | null) => void; onClose: () => void
}) {
  const [draft, setDraft] = useState<Bill | null>(bill ?? null)
  const [img, setImg] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [zoom, setZoom] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const dirty = JSON.stringify(draft) !== JSON.stringify(bill ?? null)
  const fmt2 = cents(draft?.currency || txn.currency || currency)

  useEffect(() => {
    let url = ''
    if (bill?.hasImage) billImage.get(txn.id).then(b => { if (b) { url = URL.createObjectURL(b); setImg(url) } })
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [txn.id, bill?.hasImage])

  const scan = async (file: File) => {
    setErr(''); setBusy(true)
    try {
      const { bill: b, blob } = await scanBill(apiKey, file)
      const kept = await billImage.put(txn.id, blob)
      setImg(old => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(blob) })
      const next = { ...b, note: draft?.note, hasImage: kept, at: Date.now() }
      setDraft(next)
      onSave(next) // the photo is already stored, so keep the matching items too
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const setItem = (i: number, patch: Partial<BillItem>) => setDraft(d => d && { ...d, items: d.items.map((x, k) => (k === i ? { ...x, ...patch } : x)) })
  const remove = () => { billImage.del(txn.id); setImg(''); setDraft(null); onSave(null) }
  const sum = draft ? Math.round(draft.items.reduce((a, i) => a + (i.price || 0), 0) * 100) / 100 : 0
  const charged = Math.abs(txn.amount)
  const off = draft && draft.total > 0 && Math.abs(draft.total - charged) > Math.max(1, charged * 0.02)

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="Bill">
        <header>
          <div className="spark"><Receipt size={16} /></div>
          <div className="grow"><b>{draft?.merchant || txn.description}</b>
            <div className="muted small">{txn.date} · {txn.amount > 0 ? '+' : '−'}{money(txn.currency || currency).full(charged)}{txn.account ? ` · ${txn.account}` : ''}</div></div>
          <button className="icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </header>

        <div className="acc-body">
          <div className="acc-note">For your records only. A bill never changes this transaction, your totals or any balance.</div>
          <input ref={fileRef} type="file" accept="image/*,application/pdf" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) scan(f) }} />
          {!apiKey && <div className="acc-note bad">Reading bills uses the AI assistant. Open the assistant (chat icon) and add a Gemini API key first.</div>}
          {err && <div className="acc-note bad" onClick={() => setErr('')}>{err}</div>}

          {!draft && (
            <button className="bill-drop" disabled={busy || !apiKey} onClick={() => fileRef.current?.click()}>
              <Camera size={28} />
              <b>{busy ? 'Reading the bill…' : 'Attach a bill'}</b>
              <span className="muted small">Take a photo or pick an image or PDF. The items on it are listed for you.</span>
            </button>
          )}

          {draft && (
            <>
              {img && (
                <button className={`bill-img${zoom ? ' zoom' : ''}`} onClick={() => setZoom(z => !z)} title={zoom ? 'Shrink' : 'Enlarge'}>
                  <img src={img} alt="Bill" />
                </button>
              )}
              {off && <div className="acc-note">The bill total ({fmt2(draft.total)}) differs from the charge ({fmt2(charged)}). That's fine if it was split, tipped or paid partly another way.</div>}
              <div className="tablewrap"><table className="bill-items">
                <thead><tr><th>Item</th><th className="r">Qty</th><th className="r">Price</th><th /></tr></thead>
                <tbody>{draft.items.map((it, i) => (
                  <tr key={i}>
                    <td><input type="text" value={it.name} aria-label="Item" onChange={e => setItem(i, { name: e.target.value })} /></td>
                    <td className="r"><input type="number" min={1} value={it.qty} aria-label="Quantity" onChange={e => setItem(i, { qty: +e.target.value || 1 })} /></td>
                    <td className="r"><input type="number" step="0.01" value={it.price} aria-label="Price" onChange={e => setItem(i, { price: +e.target.value || 0 })} /></td>
                    <td><button className="icon" aria-label="Remove item" onClick={() => setDraft(d => d && { ...d, items: d.items.filter((_, k) => k !== i) })}><X size={14} /></button></td>
                  </tr>))}</tbody>
                <tfoot>
                  <tr><td colSpan={4}><button className="tag" onClick={() => setDraft(d => d && { ...d, items: [...d.items, { name: '', qty: 1, price: 0 }] })}><Plus size={12} /> Add item</button></td></tr>
                  {draft.tax > 0 && <tr><td className="muted">Tax</td><td /><td className="r num muted">{fmt2(draft.tax)}</td><td /></tr>}
                  <tr><td><b>{draft.items.length} item{draft.items.length === 1 ? '' : 's'}</b></td><td /><td className="r num"><b>{fmt2(draft.total || sum)}</b></td><td /></tr>
                </tfoot>
              </table></div>
              <textarea rows={2} placeholder="Note (optional), e.g. warranty until 2028" value={draft.note ?? ''} onChange={e => setDraft(d => d && { ...d, note: e.target.value || undefined })} />
              <div className="chips-row">
                <button className="btn primary" disabled={!dirty} onClick={() => draft && onSave({ ...draft, items: draft.items.filter(i => i.name.trim()) })}>{dirty ? 'Save changes' : 'Saved'}</button>
                <button className="btn" disabled={busy || !apiKey} onClick={() => fileRef.current?.click()}><Camera size={16} />{busy ? 'Reading…' : 'Replace bill'}</button>
                <button className="btn" onClick={remove}><Trash2 size={16} />Remove</button>
              </div>
            </>
          )}
        </div>
      </aside>
    </>
  )
}
