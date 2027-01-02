import { readBill } from './llm'
import { invest } from './bank'

/** Items bought in one transaction. Purely a record: never read by any total, balance or chart. */
export interface BillItem { name: string; qty: number; price: number; untaxed?: boolean }
export interface Bill {
  merchant: string
  date: string
  currency: string
  items: BillItem[]
  tax: number
  tip?: number        // read from the bill; used when splitting it
  discount?: number
  total: number
  cash?: number | 'unclear'   // the part of the total paid in cash, when the bill says how it was paid (the whole total when it was all cash, 0 when it was all card)
  note?: string
  hasImage?: boolean
  at: number
}

const num = (v: unknown) => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? n : 0 }

/** How much of the total was cash: 'unclear' when the payment lines do not add up to it (so nothing is guessed), undefined when there are none. */
function cashPaid(total: number, cash: number, card: number, change: number): number | 'unclear' | undefined {
  if (!(total > 0) || (!(cash > 0) && !(card > 0))) return undefined
  const near = (n: number) => Math.abs(n - total) <= 0.051   // cash totals are rounded to 5 cents
  if (!(cash > 0)) return near(card) ? 0 : 'unclear'
  if (!(card > 0)) return near(cash - Math.abs(change)) || (!change && cash > total) ? total : 'unclear'
  return near(cash + card - Math.abs(change)) && card < total ? Math.round((total - card) * 100) / 100 : 'unclear'
}

/** Turns the model's JSON into a clean Bill. Throws when no line items were found. */
export function parseBill(raw: string): Omit<Bill, 'at' | 'hasImage'> {
  let j: any
  try { j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, '').trim()) } catch { throw new Error('Could not read this bill. Try a clearer, well-lit photo.') }
  const items: BillItem[] = (Array.isArray(j?.items) ? j.items : [])
    .map((i: any) => ({ name: String(i?.name ?? '').trim(), qty: Math.max(1, num(i?.qty) || 1), price: num(i?.price), ...(i?.taxed === false ? { untaxed: true } : {}) }))
    .filter((i: BillItem) => i.name)
  if (!items.length) throw new Error('No purchased items were found on this image. Is it a bill or receipt?')
  const total = num(j.total) || Math.round(items.reduce((a, i) => a + i.price, 0) * 100) / 100
  const cash = cashPaid(total, num(j.paid_cash), num(j.paid_card), num(j.change))
  return { merchant: String(j.merchant ?? '').trim(), date: /^\d{4}-\d{2}-\d{2}$/.test(j.date ?? '') ? j.date : '', currency: String(j.currency ?? '').trim().toUpperCase().slice(0, 3), items, tax: num(j.tax), ...(num(j.tip) ? { tip: num(j.tip) } : {}), ...(num(j.discount) ? { discount: Math.abs(num(j.discount)) } : {}), total, ...(cash !== undefined ? { cash } : {}) }
}

const toBase64 = (buf: ArrayBuffer) => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s) }

/** Shrinks a photo so it reads fine but stays small (phone photos are several MB). PDFs pass through untouched. */
export async function prepare(file: File): Promise<{ mime: string; blob: Blob }> {
  if (!file.type.startsWith('image/')) {
    if (file.type === 'application/pdf') return { mime: file.type, blob: file }
    throw new Error('Choose a photo (JPG, PNG, HEIC) or a PDF of the bill.')
  }
  try {
    const bmp = await createImageBitmap(file)
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) })
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.82))
    if (blob) return { mime: 'image/jpeg', blob }
  } catch { /* browser can't decode it (e.g. HEIC): send the original */ }
  return { mime: file.type, blob: file }
}

/** Reads a bill file and returns the items on it plus the (shrunk) file to keep. */
export async function scanBill(apiKey: string, file: File): Promise<{ bill: Omit<Bill, 'at' | 'hasImage'>; blob: Blob }> {
  const { mime, blob } = await prepare(file)
  const raw = await readBill(apiKey, mime, toBase64(await blob.arrayBuffer()))
  return { bill: parseBill(raw), blob }
}

/** The bill photos live in IndexedDB (localStorage is too small for them), keyed by transaction id. */
const DB = 'spendlens-bills'
const open = () => new Promise<IDBDatabase>((res, rej) => {
  const r = indexedDB.open(DB, 1)
  r.onupgradeneeded = () => r.result.createObjectStore('img')
  r.onsuccess = () => res(r.result)
  r.onerror = () => rej(r.error)
})
const run = async <T,>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) => {
  const db = await open()
  return new Promise<T>((res, rej) => { const rq = f(db.transaction('img', mode).objectStore('img')); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error) })
}
const local = {
  put: (id: string, blob: Blob) => run('readwrite', s => s.put(blob, id)).then(() => true, () => false),
  get: (id: string) => run<Blob | undefined>('readonly', s => s.get(id)).catch(() => undefined),
  del: (id: string) => run('readwrite', s => s.delete(id)).catch(() => undefined),
}
const fromBase64 = (b64: string, mime: string) => { const s = atob(b64); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return new Blob([b], { type: mime }) }
const upload = async (id: string, blob: Blob) => { await invest.billImagePut(id, blob.type || 'image/jpeg', toBase64(await blob.arrayBuffer())); return true }

/**
 * Bill photos are kept on the SpendLens server (encrypted, so every device can show them) with a copy in this
 * browser's IndexedDB for speed and offline use.
 */
export const billImage = {
  /** Saves locally and on the server. True when at least one copy was kept. */
  put: async (id: string, blob: Blob) => {
    const [here, there] = await Promise.all([local.put(id, blob), upload(id, blob).catch(() => false)])
    return here || there
  },
  /** This browser's copy, or the server's (then cached here). */
  get: async (id: string) => {
    const here = await local.get(id)
    if (here) return here
    try { const r = await invest.billImageGet(id); const b = fromBase64(r.data, r.mime); local.put(id, b); return b } catch { return undefined }
  },
  del: async (id: string) => { await Promise.all([local.del(id), invest.billImageDel(id).catch(() => undefined)]) },
}

/** Sends photos that only exist in this browser (attached before photos were shared) up to the server. Returns how many. */
export async function uploadMissingBillImages(bills: Record<string, Bill>): Promise<number> {
  const want = Object.entries(bills).filter(([, b]) => b.hasImage).map(([id]) => id)
  if (!want.length) return 0
  const have = new Set((await invest.billImageIds()).ids)
  let n = 0
  for (const id of want) {
    if (have.has(id)) continue
    const blob = await local.get(id)
    if (blob && await upload(id, blob).catch(() => false)) n++
  }
  return n
}
