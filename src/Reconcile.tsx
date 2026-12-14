import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import './reconcile.css'

/* The landing hero: three raw exports reconcile into one statement as you scroll.
   Scroll sets a target; the board follows it on a critically damped spring and settles on the
   nearest rest state when scrolling stops. Engine is imperative (13 rows, transforms only) and
   lives in one effect with full cleanup. Approved prototype: public/proto/hero.html. */

type Row = {
  s: 'chq' | 'card' | 'sav'; d: string; raw: string; n: string; sub: string; c: string; a: number; x?: 'pay' | 'sav' | 'dup'; refund?: boolean
}
const SRC = [
  { id: 'chq', name: 'Chequing ••4412', file: 'chequing.csv' },
  { id: 'card', name: 'Credit card ••1009', file: 'card-activity.csv' },
  { id: 'sav', name: 'Savings ••7730', file: 'savings.csv' },
] as const
const CAT: Record<string, string> = { Income: '#1f6b4f', Housing: '#5b7fa8', Groceries: '#7a9a3a', Transport: '#c08a2a', Subscriptions: '#8a6bb0', Dining: '#b0614a', Refund: '#1f6b4f' }
const ROWS: Row[] = [
  { s: 'chq', d: '2026-11-28', raw: 'PAYROLL DEP ACME INC', n: 'Payroll', sub: 'Acme Inc', c: 'Income', a: 2640 },
  { s: 'card', d: '2026-11-29', raw: 'LOBLAWS #1123 TORONTO ON', n: 'Loblaws', sub: 'Groceries', c: 'Groceries', a: -84.17 },
  { s: 'card', d: '2026-11-30', raw: 'PRESTO FARE/TORONTO', n: 'Presto', sub: 'Transit fare', c: 'Transport', a: -3.3 },
  { s: 'sav', d: '2026-11-30', raw: 'INTEREST PAID', n: 'Interest', sub: 'Savings', c: 'Income', a: 4.12 },
  { s: 'chq', d: '2026-12-01', raw: 'E-TFR RAGHU RENT', n: 'Rent', sub: 'E-transfer to Raghu', c: 'Housing', a: -1450 },
  { s: 'card', d: '2026-12-01', raw: 'SPOTIFY P0A1B2 STOCKHOLM', n: 'Spotify', sub: 'Monthly plan', c: 'Subscriptions', a: -11.99 },
  { s: 'chq', d: '2026-12-02', raw: 'CC PMT ••1009', n: 'Card payment', sub: 'Chequing → card', c: 'Transfer', a: -612.4, x: 'pay' },
  { s: 'card', d: '2026-12-02', raw: 'PAYMENT RECEIVED THANK YOU', n: 'Card payment', sub: 'Chequing → card', c: 'Transfer', a: 612.4, x: 'pay' },
  { s: 'chq', d: '2026-12-03', raw: 'TFR TO SAV ••7730', n: 'To savings', sub: 'Chequing → savings', c: 'Transfer', a: -400, x: 'sav' },
  { s: 'sav', d: '2026-12-03', raw: 'TFR FROM CHQ ••4412', n: 'To savings', sub: 'Chequing → savings', c: 'Transfer', a: 400, x: 'sav' },
  { s: 'card', d: '2026-12-04', raw: 'UBER* EATS PENDING', n: 'Uber Eats', sub: 'Pending, then posted', c: 'Dining', a: -27.65, x: 'dup' },
  { s: 'card', d: '2026-12-04', raw: 'UBER* EATS TORONTO', n: 'Uber Eats', sub: 'Dinner', c: 'Dining', a: -27.65 },
  { s: 'chq', d: '2026-12-05', raw: 'INTERAC E-TFR FROM J LEE', n: 'J. Lee', sub: 'Paid back for dinner', c: 'Refund', a: 38.5, refund: true },
]
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const niceDate = (iso: string) => { const p = iso.split('-'); return `${MON[+p[1] - 1]} ${+p[2]}` }
const money = (v: number, sign = false) => (v < 0 ? '−' : sign && v > 0 ? '+' : '') + '$' + Math.abs(v).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

let naiveIn = 0, naiveOut = 0, inc = 0, out = 0
for (const r of ROWS) {
  if (r.a > 0) naiveIn += r.a; else naiveOut -= r.a
  if (r.x) continue
  if (r.refund) out -= r.a; else if (r.a > 0) inc += r.a; else out -= r.a
}
const kept = inc - out
const READOUT = [
  'Three exports · 13 rows · scroll to reconcile',
  'Reading every row and putting them in date order',
  'Found a card payment and a savings transfer: your money, moving between your accounts',
  'Removing what was counted twice · 1 duplicate folded',
  '10 real transactions · balances match',
]

export default function Reconcile({ cta }: { cta: ReactNode }) {
  const root = useRef<HTMLElement>(null)
  useEffect(() => {
    const hero = root.current
    if (!hero) return
    const $ = <T extends Element>(s: string) => hero.querySelector(s) as T
    const board = $<HTMLDivElement>('.rc-board'), track = $<HTMLDivElement>('.rc-track')
    const readout = $<HTMLSpanElement>('.rc-readout'), bar = $<HTMLElement>('.rc-progress i'), toggle = $<HTMLButtonElement>('.rc-toggle')
    board.textContent = ''
    const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
    const outq = (t: number) => 1 - Math.pow(1 - t, 4)
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t
    const zOf = (id: string) => SRC.findIndex(q => q.id === id) * 2 + 2

    const slips = SRC.map((s, i) => {
      const el = document.createElement('div'); el.className = 'rc-slip'; el.style.zIndex = String(i * 2 + 1)
      el.innerHTML = `<div class="rc-slip-head"><span>${s.name}</span><span>${s.file}</span></div>`
      board.appendChild(el); return el
    })
    const sheet = document.createElement('div'); sheet.className = 'rc-sheet'; sheet.style.zIndex = '0'
    sheet.innerHTML = '<div class="rc-sheet-head"><b>Your statement</b><span class="rc-range"><span class="long">Nov 28 – Dec 5, 2026 · 3 accounts</span><span class="short">Nov 28 – Dec 5</span></span></div>' +
      '<div class="rc-cols"><span>Date</span><span>What</span><span class="hc">Category</span><span style="text-align:right">Amount</span></div>' +
      '<div class="rc-foot"><div><span>Money in</span><b data-k="in">$0.00</b><s data-k="nin"></s></div><div><span>Money out</span><b data-k="out">$0.00</b><s data-k="nout"></s></div><div class="kept"><span>Kept</span><b data-k="kept">$0.00</b><s></s></div></div>' +
      '<div class="rc-stamp"><b>Reconciled</b><span>balances match</span></div>'
    board.appendChild(sheet)
    const q = (k: string) => sheet.querySelector(`[data-k="${k}"]`) as HTMLElement
    const range = sheet.querySelector('.rc-range') as HTMLElement, cols = sheet.querySelector('.rc-cols') as HTMLElement
    const foot = sheet.querySelector('.rc-foot') as HTMLElement, stamp = sheet.querySelector('.rc-stamp') as HTMLElement
    const fin = q('in'), fout = q('out'), fkept = q('kept'), nin = q('nin'), nout = q('nout')
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'rc-links'); board.appendChild(svg)

    type R = Row & { li: number; ki: number; el: HTMLDivElement; raw$: HTMLElement; clean$: HTMLElement; strip$: HTMLElement; strike$: HTMLElement; c1$: HTMLElement | null; c2$: HTMLElement | null; sl?: Slip; ly?: number }
    type Slip = { x: number; y: number; w: number; h: number; r: number }
    let keepIdx = 0
    const R: R[] = ROWS.map((r, i) => {
      const el = document.createElement('div'); el.className = 'rc-row'; el.style.zIndex = String(zOf(r.s))
      const tag = r.x === 'dup' ? 'Duplicate, folded' : r.x ? '⇄ Your own money' : ''
      el.innerHTML =
        `<span class="rc-strip"></span><div class="rc-raw"><span class="d">${r.d}</span><span class="n" style="font-weight:400">${r.raw}</span><span class="a">${r.a < 0 ? '-' : ''}${Math.abs(r.a).toFixed(2)}</span></div>` +
        `<div class="rc-clean"><span class="d">${niceDate(r.d)}</span><span class="n">${r.n}<small>${r.sub}</small></span><span class="c"><span class="c1"><i style="--dot:${CAT[r.c] || 'var(--subtle)'}"></i>${r.x === 'dup' ? 'Dining' : r.x ? 'Payment' : r.c}</span>${tag ? `<span class="c2">${tag}</span>` : ''}</span><span class="a${r.a > 0 ? ' in' : ''}">${money(r.a, true)}</span></div>` +
        '<span class="rc-rule"></span><span class="rc-strike"></span>'
      board.appendChild(el)
      return { ...r, li: i, ki: r.x ? -1 : keepIdx++, el, raw$: el.querySelector('.rc-raw')!, clean$: el.querySelector('.rc-clean')!, strip$: el.querySelector('.rc-strip')!, strike$: el.querySelector('.rc-strike')!, c1$: el.querySelector('.c1'), c2$: el.querySelector('.c2') }
    })
    const keepBefore = R.map(r => R.slice(0, r.li).filter(x => !x.x).length)
    const bySrc: Record<string, R[]> = {}; SRC.forEach(s => { bySrc[s.id] = R.filter(r => r.s === s.id) })
    const pairs = (['pay', 'sav', 'dup'] as const).map(k => {
      const rows = R.filter(r => r.x === k || (k === 'dup' && r.n === 'Uber Eats'))
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); svg.appendChild(p)
      return { rows, path: p }
    })

    const ROT = [-2.4, 1.1, 3.0]
    let G = { W: 0, rowH: 40, head: 76, footH: 104, mobile: false, slips: [] as Slip[], sheetH: 0, sheetHB: 0, H: 0 }
    let cur = 0, lastPhase = -1

    function layout() {
      const W = board.clientWidth, mobile = innerWidth <= 960
      let rowH = mobile ? 40 : Math.max(30, Math.min(46, Math.floor((innerHeight - 470) / R.length)))
      if (innerWidth >= 2000) rowH = Math.min(52, rowH + 4)
      const head = 76, footH = mobile ? 96 : 104, slipW = mobile ? W * 0.86 : W * 0.6
      const offX = mobile ? W * 0.07 : W * 0.2, offY = mobile ? 64 : 70, slipHead = 44
      const sl: Slip[] = []
      let maxBottom = 0
      SRC.forEach((s, i) => {
        const h = slipHead + bySrc[s.id].length * rowH + 12
        const o: Slip = { x: i * offX, y: i * offY + (mobile ? 0 : 8), w: slipW, h, r: ROT[i] * Math.PI / 180 }
        sl.push(o); maxBottom = Math.max(maxBottom, o.y + h + 20)
        bySrc[s.id].forEach((r, k) => { r.sl = o; r.ly = slipHead + k * rowH })
      })
      G = { W, rowH, head, footH, mobile, slips: sl, sheetH: head + R.length * rowH + footH, sheetHB: head + keepIdx * rowH + footH, H: 0 }
      G.H = Math.max(maxBottom, G.sheetH)
      board.style.height = G.H + 'px'
      cols.style.gridTemplateColumns = mobile ? '46px minmax(0,1fr) 92px' : '56px minmax(0,1fr) minmax(150px,24%) 112px'
      cols.style.top = head - 26 + 'px'
      ;(cols.querySelector('.hc') as HTMLElement).style.display = mobile ? 'none' : ''
      R.forEach(r => { r.el.style.height = rowH + 'px'; r.el.classList.toggle('tight', rowH < 38) })
      svg.setAttribute('viewBox', `0 0 ${W} ${G.H}`); svg.setAttribute('width', String(W)); svg.setAttribute('height', String(G.H))
      render(cur)
    }

    function render(p: number) {
      cur = p
      const { W, rowH } = G
      const gather = ease(clamp((p - 0.04) / 0.46))
      const match = clamp((p - 0.56) / 0.12)
      const collapse = ease(clamp((p - 0.7) / 0.14))
      const settle = clamp((p - 0.84) / 0.12)
      slips.forEach((el, i) => {
        const s = G.slips[i]
        el.style.width = s.w + 'px'; el.style.height = s.h + 'px'
        el.style.transform = `translate(${lerp(s.x, 0, gather)}px,${lerp(s.y, 0, gather)}px) rotate(${lerp(s.r, 0, gather)}rad)`
        el.style.opacity = String(1 - clamp(gather / 0.45))
      })
      const sheetH = lerp(G.sheetH, G.sheetHB, collapse)
      sheet.style.width = W + 'px'; sheet.style.height = sheetH + 'px'
      sheet.style.opacity = String(clamp((gather - 0.5) / 0.35))
      sheet.style.zIndex = gather > 0.7 ? '7' : '0'
      sheet.style.transform = `translate(0,${lerp(10, 0, gather)}px)`
      R.forEach(r => {
        r.el.style.zIndex = String(gather > 0.7 ? 8 : zOf(r.s))
        const t = ease(clamp((p - 0.04 - r.li * 0.016) / 0.3))
        const s = r.sl!, ly0 = r.ly!
        const sx = s.x - ly0 * Math.sin(s.r), sy = s.y + ly0 * Math.cos(s.r)
        const ya = G.head + r.li * rowH, yb = r.x ? ya : G.head + r.ki * rowH
        const lx = lerp(sx, 0, t), rot = lerp(s.r, 0, t)
        let ly = lerp(sy, ya, t)
        ly = r.x ? lerp(ly, G.head + Math.max(0, keepBefore[r.li] - 0.5) * rowH, collapse) : lerp(ly, yb, collapse)
        r.el.style.width = lerp(s.w, W, t) + 'px'
        r.strip$.style.opacity = String(Math.sin(Math.PI * t))
        if (t > 0 && t < 1) r.el.style.zIndex = String(30 + r.li)
        r.el.style.transform = `translate(${lx}px,${ly}px) rotate(${rot}rad) scaleY(${r.x ? lerp(1, 0.6, collapse) : 1})`
        const c = clamp((t - 0.7) / 0.3)
        r.raw$.style.opacity = String(1 - c); r.clean$.style.opacity = String(c)
        if (r.x) {
          r.strike$.style.transform = `scaleX(${match})`
          r.clean$.style.opacity = String(c * lerp(1, 0.45, match))
          if (r.c2$ && r.c1$) { r.c2$.style.opacity = String(match); r.c1$.style.opacity = String(1 - match) }
          r.el.style.opacity = String(1 - collapse)
        } else r.el.style.opacity = '1'
      })
      pairs.forEach(pr => {
        const [a, b] = pr.rows
        const y1 = G.head + a.li * rowH + rowH / 2, y2 = G.head + b.li * rowH + rowH / 2, x = W - 6, k = G.mobile ? 8 : 14
        pr.path.setAttribute('d', `M${x} ${y1} C${x + k} ${y1} ${x + k} ${y2} ${x} ${y2}`)
        const len = y2 - y1 + k * 2
        pr.path.style.strokeDasharray = String(len); pr.path.style.strokeDashoffset = String(len * (1 - match)); pr.path.style.opacity = String(1 - collapse)
      })
      foot.style.top = sheetH - G.footH + 'px'
      foot.style.opacity = String(clamp((match - 0.2) / 0.6))
      const tt = outq(collapse * 0.6 + settle * 0.4)
      fin.textContent = money(lerp(naiveIn, inc, tt)); fout.textContent = money(lerp(naiveOut, out, tt)); fkept.textContent = money(lerp(naiveIn - naiveOut, kept, tt))
      nin.textContent = collapse > 0.05 ? money(naiveIn) : ''; nout.textContent = collapse > 0.05 ? money(naiveOut) : ''
      nin.style.textDecoration = nout.style.textDecoration = 'line-through'
      const st = clamp((settle - 0.5) / 0.5)
      stamp.style.opacity = String(st)
      stamp.style.left = W - (G.mobile ? 118 : 186) + 'px'; stamp.style.top = (G.mobile ? 12 : sheetH - 88) + 'px'
      stamp.style.transform = `rotate(-6deg) scale(${lerp(1.18, 1, outq(st))})`
      range.style.opacity = String(G.mobile ? 1 - st : 1)
      bar.style.transform = `scaleX(${p})`
      const phase = p < 0.03 ? 0 : p < 0.56 ? 1 : p < 0.71 ? 2 : p < 0.9 ? 3 : 4
      if (phase !== lastPhase) {
        lastPhase = phase
        readout.textContent = READOUT[phase]
        toggle.textContent = phase === 4 ? 'Show raw exports' : 'Reconcile'
        toggle.setAttribute('aria-pressed', phase === 4 ? 'true' : 'false')
      }
    }

    // scroll → target → spring → render; rest on the nearest stop
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    const STOPS = [0, 0.55, 0.69, 1]
    const scroller = () => (innerWidth <= 960 ? track : hero)
    const scrollP = () => {
      const r = scroller().getBoundingClientRect(), span = r.height - innerHeight
      return span <= 0 ? null : clamp(-r.top / span / 0.92)
    }
    const yFor = (p: number) => { const el = scroller(), r = el.getBoundingClientRect(); return scrollY + r.top + p * 0.92 * (r.height - innerHeight) }
    let target = 0, shown = 0, vel = 0, raf = 0, last = 0, idle = 0, rz = 0
    const tick = (now: number) => {
      const dt = Math.min(0.032, (now - last) / 1000); last = now
      const k = 140, c = 2 * Math.sqrt(k)
      vel += (k * (target - shown) - c * vel) * dt
      shown += vel * dt
      if (Math.abs(target - shown) < 0.0004 && Math.abs(vel) < 0.002) { shown = target; vel = 0; render(shown); raf = 0; return }
      render(clamp(shown)); raf = requestAnimationFrame(tick)
    }
    const kick = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick) } }
    const settleToStop = () => {
      const p = scrollP(); if (p === null || p <= 0.002 || p >= 0.998) return
      const best = STOPS.reduce((b, s) => (Math.abs(s - p) < Math.abs(b - p) ? s : b), 0)
      if (Math.abs(best - p) > 0.004) scrollTo({ top: yFor(best), behavior: 'smooth' })
    }
    const onScroll = () => {
      if (reduce.matches) return
      const p = scrollP(); if (p === null) return
      target = p; kick()
      clearTimeout(idle); idle = window.setTimeout(settleToStop, 180)
    }
    const onToggle = () => {
      const t = cur > 0.9 ? 0 : 1
      if (reduce.matches) { board.style.opacity = '0'; setTimeout(() => { render(t); board.style.opacity = '1' }, 150); return }
      scrollTo({ top: yFor(t), behavior: 'smooth' })
    }
    const onResize = () => { clearTimeout(rz); rz = window.setTimeout(layout, 150) }
    const onReduce = () => { layout(); render(reduce.matches ? 1 : scrollP() ?? 0) }
    toggle.addEventListener('click', onToggle)
    addEventListener('scroll', onScroll, { passive: true })
    addEventListener('resize', onResize)
    reduce.addEventListener('change', onReduce)
    const start = () => { layout(); shown = target = reduce.matches ? 1 : scrollP() ?? 0; render(shown); lastPhase = -1; render(cur) }
    start()
    document.fonts?.ready.then(() => { if (root.current) layout() })
    return () => {
      cancelAnimationFrame(raf); clearTimeout(idle); clearTimeout(rz)
      toggle.removeEventListener('click', onToggle)
      removeEventListener('scroll', onScroll); removeEventListener('resize', onResize); reduce.removeEventListener('change', onReduce)
      board.textContent = ''
    }
  }, [])

  return (
    <section ref={root} className="rc" aria-labelledby="hero-title">
      <div className="rc-pin">
        <div className="rc-copy">
          <span className="rc-label">(private, read-only, yours)</span>
          <h1 id="hero-title" className="rc-title">
            <span className="ln"><span style={{ '--i': 0 } as CSSProperties}>Three exports.</span></span>
            <span className="ln"><span style={{ '--i': 1 } as CSSProperties}>One honest</span></span>
            <span className="ln"><span style={{ '--i': 2 } as CSSProperties}>statement.</span></span>
          </h1>
          <p className="rc-lede">SpendLens reads your bank, card and savings accounts, finds the money that only moved between them, and leaves the statement that’s actually true. Nothing counted twice.</p>
          {cta}
          <ul className="rc-facts">
            <li><b>Read-only</b>Accounts connect through Plaid; it can’t move money</li>
            <li><b>Encrypted</b>Stored on your own computer, not ours</li>
            <li><b>Checked</b>Every total matched against your balance</li>
          </ul>
        </div>
        <div className="rc-track">
          <figure className="rc-stage">
            <div className="rc-board" aria-hidden="true" />
            <figcaption className="sr-only">Three account exports, a chequing account, a credit card and a savings account, combine into one statement. A credit card payment and a transfer to savings are matched as money moving between your own accounts and removed, a duplicate pending charge is folded away, and the totals change from {money(naiveIn)} in and {money(naiveOut)} out to {money(inc)} in and {money(out)} out, so {money(kept)} was kept.</figcaption>
          </figure>
        </div>
        <div className="rc-under">
          <span className="rc-progress" aria-hidden="true"><i /></span>
          <span className="rc-readout">{READOUT[0]}</span>
          <button className="rc-toggle" type="button" aria-pressed="false">Reconcile</button>
        </div>
      </div>
    </section>
  )
}
