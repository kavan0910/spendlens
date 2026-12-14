import Papa from 'papaparse'
import * as XLSX from 'xlsx'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { ImportReport, Txn } from './types'
import { categorize } from './categorize'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

type Raw = { date: string; description: string; amount: number; bal?: number }
type Parsed = { raw: Raw[]; skipped: number }
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
const pad = (n: number) => String(n).padStart(2, '0')

export function parseAmount(v: unknown): number | null {
  if (typeof v === 'number') return isFinite(v) ? v : null
  if (v == null) return null
  let s = String(v).trim()
  if (!s || s === '-') return null
  let neg = /^\(.*\)$/.test(s) || /\bdr\b/i.test(s) || s.startsWith('-') || s.endsWith('-')
  s = s.replace(/\b(cr|dr)\b\.?/gi, '').replace(/[^\d.,]/g, '')
  if (!s) return null
  // 1.234,56 (EU) vs 1,234.56
  if (/,\d{2}$/.test(s) && !/\.\d{2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.')
  else s = s.replace(/,/g, '')
  const n = parseFloat(s)
  if (isNaN(n)) return null
  return neg ? -Math.abs(n) : n
}

/** Decide whether slash-dates in this file are D/M or M/D by scanning all of them. */
function detectDMY(samples: string[]): boolean {
  let dm = 0, md = 0
  for (const s of samples) {
    const m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-]\d{2,4}/)
    if (!m) continue
    if (+m[1] > 12) dm++
    if (+m[2] > 12) md++
  }
  return md <= dm // default to day-first
}

export function parseDate(v: unknown, dayFirst: boolean): string | null {
  if (v instanceof Date) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = XLSX.SSF.parse_date_code(v)
    return `${d.y}-${pad(d.m)}-${pad(d.d)}`
  }
  const s = String(v ?? '').trim()
  let m = s.match(/^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/)
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/)
  if (m) {
    let [a, b, y] = [+m[1], +m[2], +m[3]]
    if (y < 100) y += 2000
    const [d, mo] = dayFirst ? [a, b] : [b, a]
    if (mo > 12 || d > 31) return null
    return `${y}-${pad(mo)}-${pad(d)}`
  }
  m = s.match(/^(\d{1,2})[\s\-\/]([A-Za-z]{3})[a-z]*[\s\-\/,]*(\d{2,4})/)
  if (m) {
    const mo = MONTHS.indexOf(m[2].toLowerCase()) + 1
    if (!mo) return null
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]
    return `${y}-${pad(mo)}-${pad(+m[1])}`
  }
  m = s.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/)
  if (m) {
    const mo = MONTHS.indexOf(m[1].toLowerCase()) + 1
    if (mo) return `${m[3]}-${pad(mo)}-${pad(+m[2])}`
  }
  return null
}

function rowsToRaw(rows: unknown[][]): Parsed {
  const norm = (c: unknown) => String(c ?? '').toLowerCase().trim()
  const isHeader = (r: unknown[]) => {
    const t = r.map(norm)
    return t.some(c => /date/.test(c)) && t.some(c => /amount|debit|credit|withdraw|deposit|dr|cr/.test(c))
  }
  const hi = rows.findIndex(isHeader)
  if (hi < 0) throw new Error('Could not find a header row with Date and Amount columns')
  const head = rows[hi].map(norm)
  const find = (re: RegExp, skip: number[] = []) => head.findIndex((h, i) => re.test(h) && !skip.includes(i))
  const iDate = find(/date/)
  const iDebit = find(/debit|withdraw|paid out|money out|\bdr\b/)
  const iCredit = find(/credit|deposit|paid in|money in|\bcr\b/, [iDebit])
  const iAmt = find(/^amount|amount\b|^value$/, [iDebit, iCredit])
  const iBal = find(/balance/)
  const iType = find(/^type$|dr\/cr|cr\/dr|transaction type/)
  const used = [iDate, iDebit, iCredit, iAmt, iType, iBal]
  let iDesc = find(/desc|narration|particular|details|memo|payee|merchant|remarks|reference/, used)
  if (iDesc < 0) iDesc = head.findIndex((_, i) => !used.includes(i))
  const body = rows.slice(hi + 1)
  const dayFirst = detectDMY(body.map(r => String(r[iDate] ?? '')))
  const out: Raw[] = []
  let skipped = 0
  for (const r of body) {
    if (r.every(c => String(c ?? '').trim() === '')) continue
    const date = parseDate(r[iDate], dayFirst)
    if (!date) { skipped++; continue }
    let amount: number | null = null
    if (iDebit >= 0 || iCredit >= 0) {
      const d = iDebit >= 0 ? parseAmount(r[iDebit]) : null
      const c = iCredit >= 0 ? parseAmount(r[iCredit]) : null
      if (d) amount = -Math.abs(d)
      else if (c) amount = Math.abs(c)
    } else if (iAmt >= 0) {
      amount = parseAmount(r[iAmt])
      if (amount != null && iType >= 0) {
        const t = norm(r[iType])
        if (/debit|dr|withdraw/.test(t)) amount = -Math.abs(amount)
        else if (/credit|cr|deposit/.test(t)) amount = Math.abs(amount)
      }
    }
    if (amount == null || amount === 0) { skipped++; continue }
    const bal = iBal >= 0 ? parseAmount(r[iBal]) : null
    out.push({ date, description: String(r[iDesc] ?? '').replace(/\s+/g, ' ').trim() || 'Unknown', amount, ...(bal != null ? { bal } : {}) })
  }
  return { raw: out, skipped }
}

/** Verify parsed amounts against the statement's running balance (tries file order and reversed). */
export function reconcile(rows: Raw[]): { checked: number; matched: number } {
  const run = (list: Raw[]) => {
    let checked = 0, matched = 0
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1].bal, b = list[i].bal
      if (a == null || b == null) continue
      checked++
      if (Math.abs(b - a - list[i].amount) < 0.011) matched++
    }
    return { checked, matched }
  }
  const f = run(rows), r = run([...rows].reverse())
  return r.matched > f.matched ? r : f
}

async function parsePdf(file: File): Promise<Parsed> {
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
  const lines: string[] = []
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent()
    const byY = new Map<number, { x: number; s: string }[]>()
    for (const it of tc.items as any[]) {
      if (!it.str?.trim()) continue
      const y = Math.round(it.transform[5] / 3)
      ;(byY.get(y) ?? byY.set(y, []).get(y)!).push({ x: it.transform[4], s: it.str })
    }
    ;[...byY.entries()].sort((a, b) => b[0] - a[0]).forEach(([, v]) =>
      lines.push(v.sort((a, b) => a.x - b.x).map(i => i.s).join('  ')))
  }
  const dateRe = /^\s*(\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s\-][A-Za-z]{3}[a-z]*[\s\-,]*\d{2,4})/
  const dayFirst = detectDMY(lines.map(l => l.trim()))
  const numRe = /-?\(?\d[\d,]*\.\d{2}\)?(?:\s?(?:Cr|Dr|CR|DR))?/g
  const out: Raw[] = []
  let prevBal: number | null = null
  for (const l of lines) {
    const dm = l.match(dateRe)
    if (!dm) continue
    const date = parseDate(dm[1], dayFirst)
    if (!date) continue
    const rest = l.slice(dm[0].length)
    const nums = [...rest.matchAll(numRe)]
    if (!nums.length) continue
    const desc = rest.replace(numRe, ' ').replace(/\s+/g, ' ').trim() || 'Unknown'
    let amount: number
    if (nums.length >= 2) {
      const bal = parseAmount(nums[nums.length - 1][0])!
      const mag = Math.abs(parseAmount(nums[nums.length - 2][0])!)
      const hint = nums[nums.length - 2][0]
      if (prevBal != null) amount = bal >= prevBal ? mag : -mag
      else amount = /cr/i.test(hint) ? mag : /dr|-|\(/i.test(hint) ? -mag : /salary|credit|deposit|refund|interest/i.test(desc) ? mag : -mag
      prevBal = bal
    } else {
      const raw = nums[0][0]
      const v = parseAmount(raw)!
      amount = /cr/i.test(raw) || /salary|deposit|refund|cashback/i.test(desc) ? Math.abs(v) : v > 0 ? -v : v
    }
    out.push({ date, description: desc, amount })
  }
  if (!out.length) throw new Error('No transactions recognised in this PDF. Try exporting a CSV from your bank instead.')
  return { raw: out, skipped: 0 }
}

export async function parseFile(file: File): Promise<{ txns: Txn[]; report: ImportReport }> {
  const ext = file.name.split('.').pop()?.toLowerCase()
  let parsed: Parsed
  if (ext === 'pdf') parsed = await parsePdf(file)
  else if (ext === 'xlsx' || ext === 'xls') {
    const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true })
    parsed = rowsToRaw(XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' }))
  } else {
    const text = await file.text()
    parsed = rowsToRaw(Papa.parse<unknown[]>(text, { skipEmptyLines: true }).data)
  }
  const { raw } = parsed
  if (!raw.length) throw new Error('No transactions found in this file.')
  const seen = new Map<string, number>()
  const txns = raw.map(r => {
    const key = `${r.date}|${r.description}|${r.amount}`
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    return { id: `${key}|${n}`, date: r.date, description: r.description, amount: r.amount, category: categorize(r.description, r.amount), source: file.name }
  })
  const dates = raw.map(r => r.date).sort()
  const report: ImportReport = { file: file.name, rows: raw.length, skipped: parsed.skipped, from: dates[0], to: dates[dates.length - 1], ...reconcile(raw), at: Date.now() }
  return { txns, report }
}
