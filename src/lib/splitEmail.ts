/*
 * The email a friend gets. One function draws it from plain strings, so the preview in the app and what the server sends are the same.
 * Mail apps ignore stylesheets and modern layout, hence tables and inline styles. Every string is escaped here.
 */
export interface EmailItem { name: string; note?: string; before: string; tax: string; extra?: string; extraLabel?: string; total: string }
export interface EmailLine { date: string; title: string; amount: string; native?: string; items?: EmailItem[] }
export interface EmailModel {
  trip: string; friend: string; from: string; payTo: string; total: string
  note?: string
  lines: EmailLine[]
  fee?: string
  paid?: { label: string; amount: string }[]
}
/** A receipt under the breakdown. `src` is a cid: link when sent, a blob: link in the preview; without it only the name is shown (PDFs). */
export interface EmailReceipt { title: string; src?: string }

const str = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '')
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {})
const list = (x: unknown, max: number) => (Array.isArray(x) ? x.slice(0, max).map(obj) : [])
/** Accepts only the fields above at sane sizes (the server runs this on what the app posts). Null when the basics are missing. */
export function cleanEmail(x: unknown): EmailModel | null {
  const v = obj(x), opt = (k: string, s: string) => (s ? { [k]: s } : {})
  const m: EmailModel = {
    trip: str(v.trip, 80), friend: str(v.friend, 60), from: str(v.from, 60), payTo: str(v.payTo, 254), total: str(v.total, 40), ...opt('note', str(v.note, 2000)),
    lines: list(v.lines, 500).map(l => ({
      date: str(l.date, 20), title: str(l.title, 120), amount: str(l.amount, 40), ...opt('native', str(l.native, 40)),
      ...(Array.isArray(l.items) ? { items: list(l.items, 300).map(i => ({ name: str(i.name, 200), before: str(i.before, 40), tax: str(i.tax, 40), total: str(i.total, 40), ...opt('note', str(i.note, 60)), ...opt('extra', str(i.extra, 40)), ...opt('extraLabel', str(i.extraLabel, 40)) })) } : {}),
    })),
    ...opt('fee', str(v.fee, 40)), ...(Array.isArray(v.paid) && v.paid.length ? { paid: list(v.paid, 200).map(p => ({ label: str(p.label, 80), amount: str(p.amount, 40) })) } : {}),
  }
  return m.trip && m.friend && m.total && m.lines.length ? m : null
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
const INK = '#16211b', MUTED = '#5d6b63', LINE = '#e3e6df', GREEN = '#17664a', SOFT = '#eaf4ee'
const table = (inner: string, style = '') => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;${style}">${inner}</table>`
const pair = (left: string, right: string, style = '', pad = '14px 0') => `<tr><td valign="top" style="padding:${pad};${style}">${left}</td><td valign="top" align="right" style="padding:${pad} ;padding-left:16px;white-space:nowrap;${style}">${right}</td></tr>`
const small = (s: string) => `<div style="font-size:13px;line-height:19px;color:${MUTED};font-weight:400">${s}</div>`

function itemRow(i: EmailItem) {
  const parts = [`${esc(i.before)} before tax`, `${esc(i.tax)} tax`, ...(i.extra ? [`${esc(i.extra)} ${esc(i.extraLabel ?? '')}`.trim()] : [])].join(' + ').replace(/\+ -/g, '− ').replace(/\+ −/g, '− ')
  return pair(`<div style="font-size:14px;line-height:20px;color:${INK}">${esc(i.name)}${i.note ? ` <span style="color:${MUTED}">(${esc(i.note)})</span>` : ''}</div>${small(parts)}`, `<div style="font-size:14px;line-height:20px;color:${INK}">${esc(i.total)}</div>`, '', '7px 0')
}

export function emailHtml(m: EmailModel, receipts: EmailReceipt[] = []): string {
  const rule = `border-top:1px solid ${LINE}`
  const rows = m.lines.map((l, n) => {
    const line = n ? rule : ''
    const head = pair(
      `<div style="font-size:16px;line-height:22px;font-weight:600;color:${INK}">${esc(l.title)}</div>${small(esc(l.date))}`,
      `<div style="font-size:16px;line-height:22px;font-weight:600;color:${INK}">${esc(l.amount)}</div>${l.native ? small(esc(l.native)) : ''}`, line)
    return head + (l.items?.length ? `<tr><td colspan="2" style="padding:0 0 14px">${table(`<tr><td style="padding:5px 14px;background:#f6f7f3;border-radius:10px">${table(l.items.map(itemRow).join(''))}</td></tr>`)}</td></tr>` : '')
  }).join('')
  const extra = (label: string, amount: string) => pair(`<div style="font-size:15px;line-height:21px;color:${INK}">${esc(label)}</div>`, `<div style="font-size:15px;line-height:21px;color:${INK}">${esc(amount)}</div>`, rule, '12px 0')
  const first = esc(m.from || 'me')
  const section = (title: string, body: string) => `<tr><td style="padding:28px 28px 0"><div style="font-size:18px;line-height:24px;font-weight:700;color:${INK};padding-bottom:4px">${title}</div>${body}</td></tr>`
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(m.trip)}</title></head>
<body style="margin:0;padding:0;background:#eef0ea;font-family:${SANS};color:${INK};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden">Your share of ${esc(m.trip)} is ${esc(m.total)}.</div>
${table(`<tr><td align="center" style="padding:24px 12px">${table(`
<tr><td style="background:${GREEN};padding:30px 28px;border-radius:16px 16px 0 0;color:#ffffff">
<div style="font-size:15px;line-height:21px;color:#d3eadf">${esc(m.trip)}</div>
<div style="font-size:17px;line-height:24px;padding-top:14px">Hi ${esc(m.friend)}, your share is</div>
<div style="font-size:42px;line-height:50px;font-weight:700;letter-spacing:-1px">${esc(m.total)}</div></td></tr>
${m.note ? `<tr><td style="padding:24px 28px 0;font-size:16px;line-height:24px;white-space:pre-wrap">${esc(m.note)}</td></tr>` : ''}
${m.payTo ? `<tr><td style="padding:24px 28px 0">${table(`<tr><td style="padding:16px 18px;background:${SOFT};border-radius:12px"><div style="font-size:14px;line-height:20px;color:${MUTED}">Send an Interac e-Transfer to</div><div style="font-size:18px;line-height:26px;font-weight:700;color:${GREEN};word-break:break-all">${esc(m.payTo)}</div></td></tr>`)}</td></tr>` : ''}
${section('What it covers', table(rows + (m.fee ? extra('Currency exchange fee', m.fee) : '') + (m.paid ?? []).map(p => extra(p.label, p.amount)).join('')
  + pair('<div style="font-size:17px;line-height:24px;font-weight:700">Total to send</div>', `<div style="font-size:17px;line-height:24px;font-weight:700">${esc(m.total)}</div>`, `border-top:2px solid ${INK}`, '16px 0')))}
${receipts.length ? section(receipts.length > 1 ? 'Receipts' : 'Receipt', receipts.map(r => `<div style="padding-top:12px">${small(esc(r.title) + (r.src ? '' : ' (attached)'))}${r.src ? `<img src="${esc(r.src)}" alt="Receipt for ${esc(r.title)}" width="320" style="display:block;width:100%;max-width:320px;height:auto;margin-top:8px;border:1px solid ${LINE};border-radius:10px">` : ''}</div>`).join('')) : ''}
<tr><td style="padding:28px;font-size:15px;line-height:22px">Thanks,<br>${first}<div style="font-size:13px;line-height:19px;color:${MUTED};padding-top:16px">Questions? Just reply to this email.</div></td></tr>`, 'max-width:600px;background:#ffffff;border-radius:16px')}</td></tr>`)}
</body></html>`
}
