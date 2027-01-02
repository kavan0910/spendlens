import type { CSSProperties } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AirplaneTilt, CheckCircle, ChartLineUp, ChartPieSlice, Target, Couch as CouchIcon, GearSix, House, ListBullets, Receipt, Robot, SquaresFour, Storefront, UsersThree, X } from '@phosphor-icons/react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ArrowDownRight, ArrowUpRight, DownloadSimple as Download, Bank as Landmark, LinkSimple as Link2, ArrowsClockwise as RefreshCw, Lightbulb, ChatCircle as MessageCircle, PiggyBank, Printer, Repeat, ShieldCheck, Sparkle as Sparkles, Trash as Trash2, TrendDown as TrendingDown, TrendUp as TrendingUp, UploadSimple as Upload, Wallet, WarningCircle } from '@phosphor-icons/react'
import Accounts from './Accounts'
import Investments from './Investments'
import Markets from './Markets'
import Admin from './Admin'
import Trading from './Trading'
import Couch from './Couch'
import Trips, { hasTrips } from './TripsSlot'
import Split from './Split'
import { ME, applySplits, homeShares, incoming, nativeShares, type SplitExpense, type SplitRec, type Splits } from './lib/split'
import Landing from './Landing'
import { ThemeToggle } from './Theme'
import { PrivacyToggle } from './Privacy'
import { setPrivate, isPrivate, usePrivacy } from './lib/privacy'
import { Footer, LegalPage, NotFound } from './Pages'
import Assistant from './Assistant'
import Bills from './Bills'
import { uploadMissingBillImages, type Bill } from './lib/bills'
import Tip from './Tip'
import CountUp from './CountUp'
import { parseFile } from './lib/parse'
import { dedupe } from './lib/dedupe'
import { HOME_DEFAULT, applyFx, convertAmount, homeRates } from './lib/fx'
import { accountLabel, acctOf, ago, invest, mergeBank } from './lib/bank'
import { reconcileSplitwise, type SwCsv, type SwPayload } from './lib/splitwise'
import { useBank } from './lib/useBank'
import { useSettingsSync } from './lib/useSettingsSync'
import { CATEGORIES, E_TRANSFER, PAID_BACK, catColor, merchantOf, payeeOf, ruleFor, setCustomCategories } from './lib/categorize'
import {
  byCategory, categoryTrend, dailySeries, dailySpend, fmtMonth, isRefund, isTransfer, largestExpenses, monthOf, monthly, dailyStats, paceSeries, recurring, savingsRateSeries, spanDays, spanMonths, spendOf, summarize, topMerchants, weekdaySpend,
} from './lib/analytics'
import { CURRENCIES, money, usePersisted } from './lib/store'
import { AddTxn } from './AddTxn'
import type { ImportReport, Txn } from './lib/types'

const NO_SPLITS: Splits = {}

export default function App() {
  const [state, setState] = usePersisted()
  const [hidden, setHidden] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('spendlens:hidden-notices') || '[]') } catch { return [] } })
  const [noticesOpen, setNoticesOpen] = useState(false)
  useEffect(() => { try { localStorage.setItem('spendlens:hidden-notices', JSON.stringify(hidden)) } catch { /* private mode */ } }, [hidden])
  const { txns, rules, currency: wanted, apiKey, imports, customCategories, fx } = state
  // CAD (by default) is where you earn and spend; the display currency only changes what the numbers are shown in
  const home = state.home ?? HOME_DEFAULT
  const autoRates = useMemo(() => Object.fromEntries(Object.entries(state.ecb ?? {}).map(([c, v]) => [c, v.rate])), [state.ecb])
  const rates = useMemo(() => homeRates(home, fx, autoRates), [home, fx, autoRates])   // 1 unit of each currency, in home currency
  const currency = wanted === home || rates[wanted] > 0 ? wanted : home                // what is actually shown (the home currency until its rate is known)
  const per = currency === home ? 1 : rates[currency]
  const fxView = useMemo(() => Object.fromEntries(Object.entries(rates).map(([c, v]) => [c, v / per])), [rates, per])   // display currency per 1 unit
  setCustomCategories(customCategories) // keep the shared category registry in sync (idempotent)
  const [pickedMonth, setMonth] = useState<string | null>(null)   // null: nothing chosen yet, so show the current month
  const [toast, setToast] = useState('')
  const [, setOver] = useState(false)
  const [chat, setChat] = useState(false)
  const [accounts, setAccounts] = useState(false)
  const routeOf = () => (location.hash.startsWith('#/') ? location.hash.slice(2).replace(/\/$/, '') : '')
  const [route, setRoute] = useState(routeOf)
  useEffect(() => { const f = () => { setRoute(routeOf()); scrollTo(0, 0) }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  const [view, setView] = useState<View>(() => (location.hash === '#investments' ? 'investments' : location.hash.startsWith('#markets') ? 'markets' : location.hash.startsWith('#trading') ? 'trading' : location.hash.startsWith('#couch') ? 'couch' : location.hash.startsWith('#trips') ? 'trips' : location.hash === '#admin' ? 'admin' : location.hash === '#split' ? 'split' : 'spending'))
  const [acct, setAcct] = useState('all')
  const [tab, setTab] = useState<Section>('overview')
  const subs = useSlide<HTMLDivElement>('x')
  const monthsSlide = useSlide<HTMLDivElement>('x')
  const [fromCommon, setFromCommon] = useState(true) // default to the period all connected accounts cover: the only apples-to-apples view
  const [loading, setLoading] = useState(false)
  const [billFor, setBillFor] = useState<Txn | null>(null)
  const bills = state.bills ?? {}
  // a bill is synced to your other devices; removing one leaves a dated marker so another device does not bring it back
  const saveBill = (id: string, b: Bill | null) => setState(s => {
    const next = { ...(s.bills ?? {}) }, gone = { ...(s.billsGone ?? {}) }
    if (b) { next[id] = { ...b, at: Date.now() }; delete gone[id] } else { delete next[id]; gone[id] = Date.now() }
    return { ...s, bills: next, billsGone: gone }
  })
  const splits = state.splits ?? NO_SPLITS
  // what the dashboard counts: split bills at your share. Derived rows are never saved back into state.txns
  const counted = useMemo(() => applySplits(txns, state.splits), [txns, state.splits])
  // split records sync like bills: each is dated, and a deletion leaves a dated marker
  const saveSplits = (put: SplitRec[], del: string[]) => setState(s => {
    const next = { ...(s.splits ?? {}) }, gone = { ...(s.splitsGone ?? {}) }, at = Date.now()
    for (const r of put) { next[r.id] = { ...r, at }; delete gone[r.id] }
    for (const id of del) { delete next[id]; gone[id] = at }
    return { ...s, splits: next, splitsGone: gone }
  })
  const [splitAsk, setSplitAsk] = useState<{ txn?: Txn; expense?: string }>({})
  // keyed by the transaction (or derived row) each split expense shows up as
  const splitOf = useMemo(() => new Map(Object.values(splits).flatMap((r): [string, SplitExpense][] => (r.kind === 'expense' && splits[r.tripId] ? [[`split:${r.id}`, r], ...(r.txnId ? [[r.txnId, r] as [string, SplitExpense]] : [])] : []))), [splits])
  const fileRef = useRef<HTMLInputElement>(null)
  usePrivacy() // re-render every figure when privacy mode flips
  // Shift+H hides or shows every amount (ignored while typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'h') return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      e.preventDefault(); setPrivate(!isPrivate())
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [])
  const $ = money(currency)
  const bank = useBank((server, items, sw) => setState(s => {
    // the first time a bank is connected, switch the display currency to the accounts' currency
    const first = !s.txns.some(t => t.id.startsWith('bank:'))
    const cur = server.find(t => t.currency && CURRENCIES.includes(t.currency))?.currency
    return { ...s, currency: first && cur ? cur : s.currency, home: first && cur ? cur : s.home, txns: reconcileSplitwise(mergeBank(s.txns, server, items, s.rules), swSource(sw, s.swCsv), s.rules).txns }
  }))

  // arriving from a "sign in again" email: open Accounts with that bank's Reconnect ready
  useEffect(() => { if (bank.signinId) setAccounts(true) }, [bank.signinId])
  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 4000) }
  /** Importing (or removing) a Splitwise CSV re-derives the Splitwise rows straight away. */
  const setSwCsv = useCallback((c: SwCsv | null) => setState(s => {
    const next = { ...s, swCsv: c ?? undefined }
    return { ...next, txns: reconcileSplitwise(s.txns, swSource(null, next.swCsv), s.rules).txns }
  }), [setState])

  const ingest = useCallback(async (files: FileList | File[]) => {
    const fresh: Txn[] = []
    const reports: ImportReport[] = []
    const errors: string[] = []
    let skipped = 0
    setLoading(true)
    for (const f of Array.from(files)) {
      try {
        const { txns: parsed, report } = await parseFile(f)
        const categorised = parsed.map(t => {
          const r = rules[merchantOf(t.description)]
          return r ? { ...t, category: ruleFor(r, t.amount) } : t
        })
        // check against what is already stored AND against files imported earlier in this same batch
        const res = dedupe([...txns, ...fresh], categorised)
        fresh.push(...res.fresh)
        skipped += res.duplicates.length
        reports.push({ ...report, duplicates: res.duplicates.length })
      } catch (e) { errors.push(`${f.name}: ${(e as Error).message}`) }
    }
    setLoading(false)
    if (reports.length) {
      // a file that added nothing new must not clutter or overwrite the report of the import that did
      const useful = [...new Map(reports.filter(r => (r.duplicates ?? 0) < r.rows).map(r => [r.file, r])).values()]
      setState(s => ({
        ...s,
        home: s.txns.length ? s.home : (s.home ?? s.currency),   // the first statement is in the currency you are looking at
        txns: [...s.txns, ...fresh].sort((a, b) => b.date.localeCompare(a.date)),
        imports: [...s.imports.filter(i => !useful.some(r => r.file === i.file)), ...useful],
      }))
      say(fresh.length
        ? `Added ${fresh.length} new transaction${fresh.length === 1 ? '' : 's'}${skipped ? ` · ${skipped} already imported, skipped` : ''}`
        : `Nothing new: all ${skipped} transaction${skipped === 1 ? ' was' : 's were'} already imported`)
    }
    if (errors.length) say(errors.join(' • '))
  }, [rules, txns, setState])

  const loadSample = useCallback(async () => {
    const text = await (await fetch('/sample-statement.csv')).text()
    await ingest([new File([text], 'sample-statement.csv', { type: 'text/csv' })])
  }, [ingest])

  const synced = useSettingsSync(state, setState, bank.available)
  // a friend's e-Transfer that matches by name and amount is recorded as paid, one at a time so each sees the balance the last one left
  const arrived = useMemo(() => incoming(splits, state.splitsGone ?? {}, txns), [splits, state.splitsGone, txns])
  useEffect(() => {
    const first = synced ? arrived.auto[0] : undefined, trip = first && splits[first.payment.tripId]
    if (!first || trip?.kind !== 'trip') return
    // kept with its own date, and never over a deletion: see incoming()
    setState(s => ((s.splitsGone?.[first.payment.id] ?? 0) >= first.payment.at ? s : { ...s, splits: { ...(s.splits ?? {}), [first.payment.id]: first.payment } }))
    if (!first.linked) say(`${trip.people.find(p => p.id === first.payment.personId)?.name} paid you by e-Transfer. Marked as paid`)
  }, [synced, arrived]) // eslint-disable-line react-hooks/exhaustive-deps
  const wide = useMedia('(min-width: 1700px)')
  // the entrance animation plays once per visit, counted from when the app (not the lock screen) first shows (index.css :root.entered)
  useEffect(() => { const t = setTimeout(() => document.documentElement.classList.add('entered'), 2600); return () => clearTimeout(t) }, [])
  // photos attached before they were shared only exist on the device that took them: send them to the server once
  const billsUploaded = useRef(false)
  useEffect(() => {
    if (!bank.available || billsUploaded.current) return
    billsUploaded.current = true
    uploadMissingBillImages(state.bills ?? {}).then(n => { if (n) say(`${n} bill photo${n === 1 ? '' : 's'} now shared with your other devices`) }).catch(() => { billsUploaded.current = false })
  }, [bank.available]) // eslint-disable-line react-hooks/exhaustive-deps

  // One-time cleanup: once real accounts are connected, drop transactions that came from uploaded statement files
  // (they're redundant, and the dashboard should only show data from the accounts themselves).
  useEffect(() => {
    if (!bank.available || !bank.items.length || state.purgedUploads) return
    const keep = (t: Txn) => t.id.startsWith('bank:') || t.id.startsWith('manual:')   // hand-added ones are not from a file
    const stale = state.txns.filter(t => !keep(t)).length
    setState(s => ({ ...s, txns: s.txns.filter(keep), imports: [], purgedUploads: true }))
    if (stale) { say(`Removed ${stale} transactions from uploaded files. Showing connected accounts only.`); bank.refresh() }   // refresh re-adds anything that had been skipped as a duplicate of an upload
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bank.available, bank.items.length, state.purgedUploads])

  // ?demo auto-loads the sample statement (handy for demos / screenshots)
  const demoTried = useRef(false)
  useEffect(() => {
    if (!demoTried.current && !txns.length && new URLSearchParams(location.search).has('demo')) { demoTried.current = true; loadSample() }
  }, [txns.length, loadSample])

  // analytics never see transfers: they would double count money moving between your own accounts
  const fxRes = useMemo(() => applyFx(counted, home, rates, currency), [counted, home, rates, currency])
  // fetch reference (ECB) rates for the display currency and for every foreign currency in the data; your own rates win
  const rateBusy = useRef(new Set<string>())
  const foreignKey = useMemo(() => [...new Set(counted.map(t => t.currency).filter((c): c is string => !!c && c !== home))].sort().join(','), [counted, home])
  useEffect(() => {
    const need = new Set(foreignKey ? foreignKey.split(',') : [])
    if (wanted !== home) need.add(wanted)
    for (const c of need) {
      const have = state.ecb?.[c]
      if (fx[c] > 0 || (have && Date.now() - have.at < 12 * 3600e3) || rateBusy.current.has(c)) continue
      rateBusy.current.add(c)
      invest.fx(c, home)
        .then(x => setState(s => ({ ...s, ecb: { ...(s.ecb ?? {}), [c]: { rate: x.rate, at: Date.now() } } })))
        .catch(() => { /* offline: the notice offers a manual rate */ })
        .finally(() => rateBusy.current.delete(c))
    }
  }, [wanted, home, foreignKey, fx, state.ecb, setState])
  const base = useMemo(() => fxRes.txns.filter(t => !isTransfer(t)), [fxRes])
  // connected institutions that start at different dates make income-vs-spending comparisons misleading
  const coverage = useMemo(() => {
    const m = new Map<string, { start: string; n: number }>()
    for (const t of counted) if (t.id.startsWith('bank:')) { const e = m.get(t.source) ?? { start: t.date, n: 0 }; if (t.date < e.start) e.start = t.date; e.n++; m.set(t.source, e) }
    const all = [...m].filter(([, v]) => v.n >= 3)
    if (all.length < 2) return null
    const starts = all.map(([, v]) => v.start).sort()
    const gap = (+new Date(starts[starts.length - 1]) - +new Date(starts[0])) / 864e5
    return gap > 31 ? { from: starts[starts.length - 1], late: all.filter(([, v]) => v.start === starts[starts.length - 1]).map(([k]) => k) } : null
  }, [counted])
  const since = fromCommon && coverage ? coverage.from : ''
  const transfers = useMemo(() => counted.filter(isTransfer), [counted])
  const baseS = useMemo(() => (since ? base.filter(t => t.date >= since) : base), [base, since])
  const months = useMemo(() => monthly(baseS), [baseS])
  // The period opens on the current month (or the latest month with data); "All time" is one tap away.
  const month = pickedMonth ?? (months.find(m => m.month === (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` })())?.month ?? months[months.length - 1]?.month ?? 'all')
  // keep the chosen month in view in the scrolling month row (on a phone it is wider than the screen)
  const monthsShown = useRef(false)
  useEffect(() => {
    const box = monthsSlide.box.current, on = box?.querySelector<HTMLElement>('button.on')
    if (!box || !on) return
    const left = on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2
    box.scrollTo({ left: Math.max(0, left), behavior: monthsShown.current ? 'smooth' : 'auto' })
    monthsShown.current = true
  }, [month, months.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const acctNames = useMemo(() => [...new Set(counted.map(acctOf))].sort(), [counted])
  const inMonth = (t: Txn) => (month === 'all' || monthOf(t.date) === month) && (acct === 'all' || acctOf(t) === acct) && (!since || t.date >= since)
  // what each category usually costs in a full month, so this period has something to be compared with
  const catAvg = useMemo(() => {
    const full = new Set(months.filter(m => !m.partial).map(m => m.month))
    const out = new Map<string, number>()
    if (!full.size) return out
    for (const c of byCategory(base.filter(t => full.has(monthOf(t.date))))) out.set(c.name, c.value / full.size)
    return out
  }, [base, months]) // eslint-disable-line react-hooks/exhaustive-deps
  // transactions that arrived with a sync while the app was open get a brief highlight
  const seen = useRef<Set<string> | null>(null)
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  useEffect(() => {
    const ids = counted.map(t => t.id)
    if (!seen.current) { if (ids.length) seen.current = new Set(ids); return }
    const add = ids.filter(id => !seen.current!.has(id))
    if (!add.length) return
    add.forEach(id => seen.current!.add(id))
    setFresh(new Set(add))
    const t = setTimeout(() => setFresh(new Set()), 2600)
    return () => clearTimeout(t)
  }, [counted])
  const scopedAll = useMemo(() => counted.filter(inMonth), [counted, month, acct, since]) // eslint-disable-line
  const scoped = useMemo(() => base.filter(inMonth), [base, month, acct, since]) // eslint-disable-line

  const recat = (t: Txn, cat: string) => {
    const key = merchantOf(t.description)
    setState(s => ({
      ...s,
      rules: { ...s.rules, [key]: cat },
      txns: s.txns.map(x => merchantOf(x.description) === key && Math.sign(x.amount) === Math.sign(t.amount) ? { ...x, category: cat, manual: true } : x),
    }))
    // derived split rows take their category from the expense, so it changes with them
    if (t.amount < 0) saveSplits(Object.values(splits).filter((r): r is SplitExpense => r.kind === 'expense' && (`split:${r.id}` === t.id || r.txnId === t.id || merchantOf(r.description) === key)).map(r => ({ ...r, category: cat })), [])
    say(`All “${key}” transactions → ${cat}`)
  }

  const setPayee = (key: string, cat: string) => {
    setState(s => ({ ...s, rules: { ...s.rules, [key]: cat }, txns: s.txns.map(t => (merchantOf(t.description) === key ? { ...t, category: ruleFor(cat, t.amount), manual: true } : t)) }))
    say(`${key.replace('E-Transfer ', '')} → ${cat === 'Person Transfers' ? 'counts as spending' : cat === 'Transfers' ? 'your own account (ignored)' : cat === PAID_BACK ? 'paid you back, so it lowers your spending' : cat}`)
  }

  const exportCsv = () => {
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`
    const rows = [['Date', 'Description', 'Amount', 'Currency', 'Category', 'Source'], ...scopedAll.map(t => [t.date, t.description, t.amount, t.currency ?? home, t.category, t.source])]
    const url = URL.createObjectURL(new Blob([rows.map(r => r.map(esc).join(',')).join('\n')], { type: 'text/csv' }))
    const a = Object.assign(document.createElement('a'), { href: url, download: `spendlens-${month}.csv` })
    a.click(); URL.revokeObjectURL(url)
  }

  /** Sets the exchange rate for a currency. With no value given it asks, pre-filled with today's ECB rate. */
  const setRate = async (c: string, value?: number) => {
    let v = value
    if (v === undefined) {
      const today = await invest.fx(c, home).catch(() => null)
      const dflt = fx[c] ?? rates[c] ?? today?.rate
      v = parseFloat(prompt(`Exchange rate: 1 ${c} = how many ${home}?${today ? `\n(Today's reference rate: ${today.rate}, ${today.date})` : ''}`, dflt ? String(dflt) : '') ?? '')
    }
    if (v && v > 0) setState(s => ({ ...s, fx: { ...s.fx, [c]: v } }))
  }
  /** Switch dashboard section, optionally scrolling to a card in it once it has rendered. */
  const goTo = (t: Section, id?: string) => {
    fade(() => setTab(t))
    if (id) setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
    else if (t !== tab) scrollTo({ top: 0 })
  }
  const switchView = (v: View) => { setSplitAsk({}); fade(() => setView(v)); scrollTo({ top: 0 }); history.replaceState(null, '', v === 'spending' ? location.pathname + location.search : `#${v}`) }
  const setCurrency = (c: string) => setState(s => ({ ...s, currency: c }))
  // the Split tab needs the bank server like the other pages, so without it there is nothing to offer
  const splitCell = bank.available ? (t: Txn) => {
    const go = (ask: { txn?: Txn; expense?: string }) => { switchView('split'); setSplitAsk(ask) }
    const e = splitOf.get(t.id)
    if (e) {
      const trip = splits[e.tripId]
      if (trip?.kind !== 'trip') return null
      const shares = homeShares(e, trip)
      return <button type="button" className="tag mini split-tag noprint" onClick={() => go({ expense: e.id })}>Your share of {money(shares ? trip.home : e.currency).full(((shares ?? nativeShares(e))?.[ME] ?? 0) / 100)}</button>
    }
    if (t.amount >= 0 || t.pending || t.covered || t.id.startsWith('split:') || t.id.startsWith('sw:')) return null
    // the raw transaction: the row may be converted or reduced
    return <button type="button" className="tag mini split-tag noprint" aria-label={`Split ${t.description}`} onClick={() => go({ txn: txns.find(x => x.id === t.id) })}><UsersThree size={12} /> Split</button>
  } : undefined

  const tabs = bank.available ? (
    <>
      <SideTabs view={view} onSwitch={switchView} consent={bank.items.some(i => i.investStatus === 'consent_required')} />
      <BottomBar view={view} onSwitch={switchView} consent={bank.items.some(i => i.investStatus === 'consent_required')} />
    </>
  ) : null

  // The navigation bar is identical on every tab (a content sized floating bar must not change width when you switch tabs).
  const navButtons = (
    <>
      {bank.available && <button className="side-btn noprint" onClick={() => setAccounts(true)} title="Accounts" aria-label={`Accounts${bank.items.length ? `, ${bank.items.length} connected` : ''}`}><Link2 size={18} /><span>Accounts</span>{bank.items.length > 0 && <i className="side-count" aria-hidden="true">{bank.items.length}</i>}</button>}
      <button className="side-btn noprint" onClick={() => setChat(true)} title="Ask about your money" aria-label="Ask AI"><MessageCircle size={18} /><span>Ask AI</span></button>
    </>
  )

  if (route) {
    return (
      <div className="wrap">
        <Header currency={wanted} setCurrency={setCurrency} tabs={tabs}>{navButtons}</Header>
        {route === 'privacy' || route === 'terms' ? <LegalPage kind={route} /> : <NotFound />}
        <Footer />
      </div>
    )
  }

  if ((view === 'markets' || view === 'trading' || view === 'couch' || view === 'trips' || view === 'admin' || view === 'split') && bank.available) {
    return (
      <div className="wrap">
        <Header currency={wanted} setCurrency={setCurrency} tabs={tabs}>{navButtons}</Header>
        <main id="main">{view === 'split' ? <Split splits={splits} arrived={synced ? arrived.ask : []} txns={txns} bills={bills} feed={{ items: bank.items.map(i => ({ name: i.institution.name, newest: i.newest })), busy: bank.syncing || bank.checking, check: () => { bank.refresh() } }} home={home} apiKey={apiKey} onSave={saveSplits} prefillTxn={splitAsk.txn} openExpense={splitAsk.expense} onTaken={() => setSplitAsk({})} say={say} /> : view === 'admin' ? <Admin /> : view === 'trading' ? <Trading base={home} /> : view === 'couch' ? <Couch /> : view === 'trips' ? <Trips apiKey={apiKey} onOpenChat={() => setChat(true)} /> : <Markets />}</main>
        <Footer />
        {toast && <div className="toast">{toast}</div>}
        <Accounts open={accounts} onClose={() => { setAccounts(false); bank.clearSignin() }} bank={bank} fmt={$.full} txns={txns} swCsv={state.swCsv ?? null} onSwCsv={setSwCsv} />
        <Assistant open={chat} onClose={() => setChat(false)} txns={fxRes.txns} data={{ txns, rules, customCategories }} onData={d => setState(s => ({ ...s, txns: d.txns, rules: d.rules, customCategories: d.customCategories }))} currency={currency} apiKey={apiKey} setApiKey={k => setState(s => ({ ...s, apiKey: k }))} />
      {billFor && <Bills key={billFor.id} txn={billFor} bill={bills[billFor.id]} apiKey={apiKey} currency={currency} onSave={b => saveBill(billFor.id, b)} onClose={() => setBillFor(null)} />}
      </div>
    )
  }

  if (view === 'investments' && bank.available) {
    return (
      <div className="wrap">
        <Header currency={wanted} setCurrency={setCurrency} tabs={tabs}>{navButtons}</Header>
        <main id="main">
        <Investments bank={bank} base={currency} fx={fxView} onRate={(c, v) => setRate(c, v === undefined ? undefined : v * per)} apiKey={apiKey} onOpenAccounts={() => setAccounts(true)} onOpenChat={() => setChat(true)}
          netDeposits={state.netDeposits ?? {}} onNetDeposit={(id, v) => setState(s => { const next = { ...(s.netDeposits ?? {}) }; if (v == null) delete next[id]; else next[id] = v; return { ...s, netDeposits: next } })} />
        </main>
        <Footer />
        {toast && <div className="toast">{toast}</div>}
        <Accounts open={accounts} onClose={() => { setAccounts(false); bank.clearSignin() }} bank={bank} fmt={$.full} txns={txns} swCsv={state.swCsv ?? null} onSwCsv={setSwCsv} />
        <Assistant open={chat} onClose={() => setChat(false)} txns={fxRes.txns} data={{ txns, rules, customCategories }} onData={d => setState(s => ({ ...s, txns: d.txns, rules: d.rules, customCategories: d.customCategories }))} currency={currency} apiKey={apiKey} setApiKey={k => setState(s => ({ ...s, apiKey: k }))} />
      {billFor && <Bills key={billFor.id} txn={billFor} bill={bills[billFor.id]} apiKey={apiKey} currency={currency} onSave={b => saveBill(billFor.id, b)} onClose={() => setBillFor(null)} />}
      </div>
    )
  }

  if (!txns.length) {
    return (
      <div className="wrap">
        <Header currency={wanted} setCurrency={setCurrency} tabs={tabs} landing />
        <Landing onFiles={ingest} fileRef={fileRef} onSample={loadSample} loading={loading} onConnect={() => setAccounts(true)} canConnect={bank.available} />
        <Accounts open={accounts} onClose={() => { setAccounts(false); bank.clearSignin() }} bank={bank} fmt={$.full} txns={txns} swCsv={state.swCsv ?? null} onSwCsv={setSwCsv} />
        {toast && <div className="toast">{toast}</div>}
      </div>
    )
  }

  const sum = summarize(scoped)
  const { income, spend, invested, saved, rate } = sum
  const months_ = month === 'all' ? spanMonths(scoped) : 1
  const days = month === 'all' ? spanDays(scoped) : new Date(+month.slice(0, 4), +month.slice(5, 7), 0).getDate()
  const cats = byCategory(scoped)
  const top = cats.slice(0, 6).map(c => c.name)
  const trend = categoryTrend(baseS, top)
  const merchants = topMerchants(scoped)
  const rec = recurring(base)
  const recTotal = rec.reduce((a, r) => a + r.avg, 0)
  const idx = months.findIndex(m => m.month === month)
  const cur = idx >= 0 ? months[idx] : null
  const prev = idx > 0 ? months[idx - 1] : null
  const comparable = !!(prev && cur && !prev.partial && !cur.partial)
  const incomeCats = byCategory(scoped, 'income')
  const daily = dailySeries(scoped)
  const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  const paceMonth = month !== 'all' ? month : months[months.length - 1]?.month
  const pIdx = months.findIndex(m => m.month === paceMonth)
  const prevPace = pIdx > 0 && !months[pIdx - 1].partial ? months[pIdx - 1].month : null      // never compare with a month the statements only half cover
  const baseAcct = acct === 'all' ? base : base.filter(t => acctOf(t) === acct)                // respect the account filter like everything else
  const paceRes = paceMonth ? paceSeries(baseAcct, paceMonth, prevPace, localToday()) : null
  const dstats = dailyStats(daily)
  // one huge day (a big transfer, rent) must not flatten every ordinary day: cap the axis near the 95th percentile and say so
  const spendDays = daily.map(d => d.value).filter(v => v > 0).sort((a, b) => a - b)
  const dailyCap = Math.max((spendDays[Math.floor(spendDays.length * 0.95)] ?? 0) * 1.25, dstats.median * 8, 50)
  const dailyClipped = dstats.peak != null && dstats.peak.value > dailyCap
  const rateSeries = savingsRateSeries(months)
  const biggest = largestExpenses(scoped, 7, new Set(rec.map(r => r.name)))
  const dates = scoped.map(t => t.date).sort()
  const period = month === 'all' ? `${fmtMonth(monthOf(dates[0] ?? ''), true)} – ${fmtMonth(monthOf(dates[dates.length - 1] ?? ''), true)}` : fmtMonth(month, true)
  const partialSet = new Set(months.filter(m => m.partial).map(m => m.month))
  const transfersIn = transfers.filter(inMonth)

  const payees = (() => {
    const m = new Map<string, { key: string; name: string; sent: number; received: number; n: number; cats: Map<string, number> }>()
    for (const t of scopedAll) {
      if (!E_TRANSFER.test(t.description)) continue
      const name = payeeOf(t.description)
      if (!name) continue
      const key = merchantOf(t.description)
      const e = m.get(key) ?? { key, name, sent: 0, received: 0, n: 0, cats: new Map() }
      if (t.amount < 0) e.sent += -t.amount; else e.received += t.amount
      e.n++; e.cats.set(t.category, (e.cats.get(t.category) ?? 0) + 1)
      m.set(key, e)
    }
    return [...m.values()].map(e => ({ ...e, cat: e.cats.has(PAID_BACK) ? PAID_BACK : [...e.cats].sort((a, b) => b[1] - a[1])[0][0] })).sort((a, b) => (b.sent + b.received) - (a.sent + a.received))
  })()
  const unreviewed = payees.filter(p => p.cat === 'Person Transfers')
  const unreviewedNet = unreviewed.reduce((a, p) => a + p.sent - p.received, 0)

  // things that make the numbers wrong or incomplete until you act: shown above every section.
  // Each can be hidden; it comes back on its own when its details change (new people to review, etc).
  const allNotices: { id: string; node: React.ReactNode }[] = []
  for (const i of bank.items.filter(i => i.status === 'login_required' || i.status === 'error'))
    allNotices.push({ id: `bank:${i.id}:${i.status}:${i.lastSync ?? ''}`, node: i.status === 'login_required'
      ? <button key={'bank' + i.id} className="tag warn" onClick={() => bank.reconnect(i.id)} title={`${i.institution.name} asks for a fresh sign-in (usually a one-time code) before it shares new transactions. Last synced ${ago(i.lastSync)}.`}>{i.institution.name}: sign in again · last synced {ago(i.lastSync)}</button>
      : <button key={'bank' + i.id} className="tag warn" onClick={() => setAccounts(true)} title={i.error ?? undefined}>{i.institution.name}: sync failed · details</button> })
  if (unreviewed.length > 0) allNotices.push({ id: `payees:${unreviewed.length}`, node: <button key="payees" className="tag warn" onClick={() => goTo('transactions', 'payees')} title="Transfers to people are counted as spending until you say which are your own accounts">{$.full(Math.max(0, unreviewedNet))} sent to {unreviewed.length} {unreviewed.length === 1 ? 'person' : 'people'} counted as spending · review</button> })
  if (coverage) allNotices.push({ id: `coverage:${since ? 'common' : 'all'}:${coverage.from}`, node: <button key="coverage" className="tag warn" onClick={() => setFromCommon(v => !v)} title="Your connected accounts cover different periods, so income and spending only line up from the date they all have data">{since ? `Comparing from ${since}, when ${coverage.late.join(', ')} starts · show all history` : `Showing all history, but ${coverage.late.join(', ')} only starts ${coverage.from} · compare from then`}</button> })
  if (wanted !== currency) allNotices.push({ id: `fxwant:${wanted}`, node: <button key="fxwant" className="tag warn" onClick={() => setRate(wanted)} title="Rates come from the European Central Bank. Click to enter one yourself">No {home} → {wanted} rate yet, so amounts are shown in {home} · set exchange rate</button> })
  for (const m of fxRes.missing) allNotices.push({ id: `fx:${m.currency}:${m.count}`, node: <button key={'fx' + m.currency} className="tag warn" onClick={() => setRate(m.currency)} title="Totals can only use one currency">{m.count} {m.currency} transaction{m.count === 1 ? '' : 's'} not included · set exchange rate</button> })
  const shownNotices = allNotices.filter(n => !hidden.includes(n.id))
  const hideNotices = (ids: string[]) => setHidden(h => [...new Set([...h, ...ids])].slice(-50))

  const insights: { icon: React.ReactNode; text: string }[] = []
  if (cats[0] && spend > 0) insights.push({ icon: <Wallet size={15} />, text: `${cats[0].name} is your biggest expense: ${$.full(cats[0].value)}, ${Math.round(cats[0].value / spend * 100)}% of spending.` })
  if (comparable && prev && cur) {
    const d = (cur.expenses - prev.expenses) / (prev.expenses || 1)
    insights.push({ icon: d > 0 ? <TrendingUp size={15} /> : <TrendingDown size={15} />, text: `Spending is ${Math.abs(Math.round(d * 100))}% ${d > 0 ? 'higher' : 'lower'} than ${fmtMonth(prev.month, true)}.` })
  } else if (month !== 'all' && partialSet.has(month)) {
    insights.push({ icon: <Lightbulb size={15} />, text: `${fmtMonth(month, true)} is only partly covered by your statements, so month to month comparisons are hidden.` })
  }
  /** A share of income people can read: a percentage up to 3× income, a plain sentence beyond it. */
  const ofIncome = (n: number, per = income) => {
    if (per <= 0) return ''
    const r = n / per
    if (Math.abs(r) <= 3) return `${Math.round(r * 100)}% of income`
    return n < 0 ? `income covered ${Math.round(income / Math.max(spend, 1) * 100)}% of spending` : `${Math.round(r)}× your income`
  }
  if (rec.length) insights.push({ icon: <Repeat size={15} />, text: `${rec.length} recurring payments cost about ${$.full(recTotal)} a month (${$.full(recTotal * 12)} a year)${income > 0 ? `, ${ofIncome(recTotal, income / months_)}` : ''}.` })
  if (income > 0) insights.push({ icon: <PiggyBank size={15} />, text: rate >= 0.2 ? `You kept ${Math.round(rate * 100)}% of income, above the common 20% target.` : rate >= 0 ? `You kept ${Math.round(rate * 100)}% of income. The common target is 20%.` : `You spent ${$.full(-saved)} more than you earned in this period.` })
  if (invested > 0) insights.push({ icon: <Landmark size={15} />, text: `${$.full(invested)} went into investments${income > 0 ? ` (${ofIncome(invested)})` : ''}. It is counted as saved, not spent.` })
  insights.push({ icon: <Sparkles size={15} />, text: `You spend about ${$.full(spend / days)} a day, or ${$.full(spend / months_)} a month.` })

  const atIdx = month === 'all' ? months.length - 1 : months.findIndex(m => m.month === month)
  const headline = income <= 0 ? 'Here is where your money went.'
    : rate >= 0.3 ? `You kept ${Math.round(rate * 100)}% of what you earned.`
    : rate >= 0.1 ? `You kept ${Math.round(rate * 100)}% of what you earned.`
    : rate >= 0 ? `You kept only ${Math.round(rate * 100)}% of what you earned.`
    : 'You spent more than you earned.'

  return (
    <div className="wrap">
      <Header currency={wanted} setCurrency={setCurrency} tabs={tabs}>{navButtons}</Header>

      <SectionRail tab={tab} onGo={s => goTo(s)} badge={unreviewed.length} />
      <div className="page-head">
        <div className="ph-copy">
          <h1>{SECTIONS.find(x => x.id === tab)?.label}</h1>
          <p>{`${period} · ${scoped.length} transactions`}</p>
        </div>
      <div className="toolbar noprint">
        <div ref={subs.box} className="subtabs" role="tablist" aria-label="Dashboard section">
          <span ref={subs.pill} className="tab-pill" aria-hidden="true" />
          {SECTIONS.map(s => (
            <button key={s.id} role="tab" aria-selected={tab === s.id} className={tab === s.id ? 'on' : ''} onClick={() => goTo(s.id)}>
              {s.label}{s.id === 'transactions' && unreviewed.length > 0 && <span className="count" title={`${unreviewed.length} people to review`}>{unreviewed.length}</span>}
            </button>
          ))}
        </div>
        {acctNames.length > 1 && (
          <select className="acct-filter" value={acct} onChange={e => setAcct(e.target.value)} aria-label="Account">
            <option value="all">All accounts</option>
            {acctNames.map(a => <option key={a} value={a}>{a}</option>)}
          </select>
        )}
        <span className="grow" />
        {!bank.items.length && <button className="btn primary" onClick={() => fileRef.current?.click()}><Upload size={15} /> Add statements</button>}
        <button className="btn icon-btn" title="Export transactions as CSV" aria-label="Export transactions as CSV" onClick={exportCsv}><Download size={15} /></button>
        <button className="btn icon-btn" title="Print this section or save it as PDF" aria-label="Print this section or save it as PDF" onClick={() => window.print()}><Printer size={15} /></button>
        <button className="btn icon-btn" title="Delete all data" aria-label="Delete all data" onClick={() => { if (confirm(bank.items.length ? 'Delete all transactions from this browser? Your connected accounts stay linked and will sync again; disconnect them in Accounts to remove them.' : 'Delete all imported transactions from this browser?')) { setState(s => ({ ...s, txns: [], imports: [] })); setMonth('all') } }}><Trash2 size={15} /></button>
        <input ref={fileRef} type="file" hidden multiple accept=".csv,.xlsx,.xls,.pdf" onChange={e => { if (e.target.files) ingest(e.target.files); e.target.value = '' }} />
      </div>
      </div>
      <div ref={monthsSlide.box} className="months noprint" role="tablist" aria-label="Period">
        <span ref={monthsSlide.pill} className="tab-pill" aria-hidden="true" />
        <button role="tab" aria-selected={month === 'all'} className={month === 'all' ? 'on' : ''} onClick={() => setMonth('all')}>All time</button>
        {months.map(m => (
          <button key={m.month} role="tab" aria-selected={month === m.month} className={month === m.month ? 'on' : ''} onClick={() => setMonth(m.month)} title={m.partial ? 'Partly covered by your statements' : undefined}>
            {fmtMonth(m.month)}{m.partial ? '*' : ''}
          </button>
        ))}
      </div>


      {shownNotices.length > 0 && (
        <div className={`notices noprint${noticesOpen ? ' open' : ''}`} role="status" aria-label="Needs your attention">
          <WarningCircle size={16} className="ic" />
          <button className="notices-sum" aria-expanded={noticesOpen} onClick={() => setNoticesOpen(o => !o)}>
            <span>{shownNotices.length} {shownNotices.length === 1 ? 'thing needs' : 'things need'} your attention</span><span className="muted">{noticesOpen ? 'Hide' : 'Show'}</span>
          </button>
          {shownNotices.map(n => (
            <span className="notice" key={n.id}>{n.node}<button className="notice-x" onClick={() => hideNotices([n.id])} title="Hide this notice" aria-label="Hide this notice"><X size={12} weight="bold" /></button></span>
          ))}
          {shownNotices.length > 1 && <button className="notice-clear" onClick={() => hideNotices(shownNotices.map(n => n.id))}>Hide all</button>}
        </div>
      )}

      <main id="main"><div className="grid" key={tab}
        onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
        onDrop={e => { e.preventDefault(); setOver(false); if (!bank.items.length) ingest(e.dataTransfer.files) }}>

        {tab === 'overview' && <>
        <section className={`hero c12 ${saved >= 0 ? 'in-black' : 'in-red'}${bank.syncing ? ' syncing' : ''}`} aria-label="This period at a glance">
          <div className="hero-bg" aria-hidden="true"><i className="hero-a1" /><i className="hero-a2" /><i className="hero-grid" /><i className="hero-paper" /></div>
          <i className="hero-sweep" aria-hidden="true" />
          {(income > 0 || spend > 0) && (
            <div className={`hero-stamp ${saved >= 0 ? 'ok' : 'over'}`} key={`${month}-${saved >= 0}`} aria-hidden="true">
              <b>{saved >= 0 ? `Kept ${$.full(saved)}` : `Over by ${$.full(-saved)}`}</b><span>{period}</span>
            </div>
          )}
          <div className="hero-head">
            <p className="hero-period">{period}</p>
            <h2 className="hero-title" aria-label={headline}>{headline.split(' ').map((w, i) => [i > 0 ? ' ' : null, <span className="mw" key={i} aria-hidden="true"><span style={{ '--i': i } as CSSProperties}>{w}</span></span>])}</h2>
          </div>
          {(income > 0 || spend > 0) && <Balance income={income} spend={spend} fmt={$.full} />}
          <div className="hero-kpis">
        <Kpi spark={months.map(m => m.income)} tint="green" cls="" at={atIdx} label="Income" icon={<ArrowDownRight size={16} />} value={$.full(income)}
          sub={month === 'all' ? (months_ > 1.5 ? `${$.full(income / months_)} / month` : '') : comparable && prev ? delta(income, prev.income, true) : ''} />
        <Kpi spark={months.map(m => m.expenses)} tint="amber" cls="" at={atIdx} label="Spending" icon={<ArrowUpRight size={16} />} value={$.full(spend)}
          sub={month === 'all' ? (months_ > 1.5 ? `${$.full(spend / months_)} / month` : '') : comparable && prev ? delta(spend, prev.expenses, false) : ''} />
        <Kpi spark={months.map(m => m.invested)} tint="blue" cls="" at={atIdx} label="Invested" icon={<Landmark size={16} />} value={$.full(invested)}
          sub={ofIncome(invested)} />
        <Kpi spark={months.map(m => m.net)} tint="violet" cls="" at={atIdx} label="Saved" icon={<PiggyBank size={16} />} value={$.full(saved)} tone={saved >= 0 ? 'up' : 'down'}
          sub={ofIncome(saved)} />
          </div>
          <div className="status-strip">
              <Trust imports={imports} banks={bank.items.length} onOpen={() => goTo('transactions', 'quality')} />
              {bank.items.length > 0 && <button className={`tag live-tag${bank.syncing ? ' busy' : ''}`} onClick={() => bank.refresh()} title="Sync now" aria-busy={bank.syncing}><RefreshCw size={11} className={bank.syncing ? 'spin' : ''} /> Live · synced {ago(Math.max(...bank.items.map(i => i.lastSync ?? 0)) || null)}</button>}
              {fxRes.foreign.filter(c => rates[c] > 0).map(c => <button key={c} className="tag" onClick={() => setRate(c)} title={fx[c] > 0 ? 'Your rate. Click to change' : 'European Central Bank reference rate. Click to set your own'}>1 {c} = {+fxView[c].toFixed(4)} {currency}</button>)}
              {partialSet.size > 0 && <span className="tag warn" title="First or last month of your statements does not cover the full month">* partial month</span>}
              {allNotices.length > shownNotices.length && <button className="tag" onClick={() => setHidden(h => h.filter(id => !allNotices.some(n => n.id === id)))} title="Show the notices you hid">{allNotices.length - shownNotices.length} hidden notice{allNotices.length - shownNotices.length === 1 ? '' : 's'} · show</button>}
              {transfersIn.length > 0 && <span className="tag" title="Moves between your own accounts and card bill payments are left out so nothing is counted twice">{transfersIn.length} transfers excluded</span>}
            </div>
        </section>

        <div className="card c8 capsules">
          <div className="card-head">
            <div><h3>Spending by month</h3><div className="sub">Tap a month to drill in{partialSet.size ? ' · faded bars are partial months' : ''}</div></div>
            {comparable && prev && prev.expenses > 0 && (() => { const d = (cur!.expenses - prev.expenses) / prev.expenses; return <span className={`delta-note num ${d <= 0 ? 'up' : 'down'}`}>{d <= 0 ? '−' : '+'}{Math.abs(Math.round(d * 1000) / 10)}% vs last month</span> })()}
          </div>
          <ResponsiveContainer width="100%" height={wide ? 380 : 300}>
            <ComposedChart data={months} margin={{ top: 10, right: 4, left: 0, bottom: 0 }} onClick={(e: any) => e?.activeLabel && setMonth(month === e.activeLabel ? 'all' : e.activeLabel)}>
              <defs>
                <linearGradient id="barHi" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--chart-accent)" /><stop offset="1" stopColor="var(--chart-accent)" stopOpacity={0.55} /></linearGradient>
                <linearGradient id="barLo" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--chart-bar-hi)" /><stop offset="1" stopColor="var(--chart-bar)" /></linearGradient>
              </defs>
              <CartesianGrid stroke="var(--line)" vertical={false} />
              <XAxis dataKey="month" tickFormatter={m => fmtMonth(m)} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} interval="preserveStartEnd" />
              <YAxis tickFormatter={$.compact} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} width={48} domain={[0, 'auto']} allowDataOverflow />
              <Tooltip cursor={{ fill: 'var(--cursor)' }} content={<Tip fmt={$.full} />} />
              <Bar dataKey="expenses" name="Spending" radius={[6, 6, 2, 2]} maxBarSize={40} animationDuration={700} animationEasing="ease-out">
                {(() => { const full = months.filter(m => !m.partial); const hi = month !== 'all' ? month : (full[full.length - 1] ?? months[months.length - 1])?.month; return months.map(m => <Cell key={m.month} fill={m.month === hi ? 'url(#barHi)' : 'url(#barLo)'} className={m.month === hi ? 'cap-hi' : 'cap'} fillOpacity={m.partial && m.month !== hi ? 0.5 : 1} />) })()}
              </Bar>
            </ComposedChart>
          </ResponsiveContainer>
        </div>

        <div className="card c4 today">
          <div className="card-head"><div><h3>Recent</h3><div className="sub">Latest spending · {period}</div></div><button className="see-all" onClick={() => goTo('transactions')}>See all<ArrowUpRight size={14} /></button></div>
          <div className="timeline" key={month}>
            {scoped.filter(t => t.amount < 0).sort((x, y) => (y.date > x.date ? 1 : y.date < x.date ? -1 : 0)).slice(0, 4).map(t => {
              const cat = t.category || 'Other'
              return (
                <div className={`tl-row${fresh.has(t.id) ? ' fresh' : ''}`} key={t.id}>
                  <span className="tl-time">{fmtDay(t.date)}</span>
                  <div className="tl-ev">
                    <b>{merchantOf(t.description) || t.description}</b>
                    <span className="tl-sub"><span className="lg" style={{ '--c': catColor(cat) } as CSSProperties}>{cat}</span></span>
                    <span className="tl-amt num" title={t.account || cat}>{$.full(-t.amount)}</span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        <Goals income={income} saved={saved} invested={invested} period={period} fmt={$.full} goals={state.goals ?? {}}
          onSet={(k, v) => setState(st => ({ ...st, goals: { ...(st.goals ?? {}), [k]: v } }))} />

        <div className="card c8 where">
          <div className="card-head"><div><h3>Where the money goes</h3><div className="sub">{period}</div></div><span className="where-total num">{$.full(spend)}</span></div>
          <div className="spend-rank" key={month}>
            {cats.slice(0, 7).map((c, i) => (
              <div className={`rank-row ${i === 0 ? 'lead' : ''}`} key={c.name}>
                <span className="rank-name">{c.name}<small className="rank-sub">{(() => {
                  const ts = scoped.filter(t => t.category === c.name && spendOf(t) > 0)
                  const top = topMerchants(ts, 1)[0]
                  const usual = catAvg.get(c.name)
                  return [`${ts.length} payment${ts.length === 1 ? '' : 's'}`, top && top.name, month !== 'all' && usual ? `usually ${$.full(usual)} a month` : ''].filter(Boolean).join(' · ')
                })()}</small></span>
                <span className="rank-bar"><i style={{ width: `${Math.max(2, c.value / (cats[0]?.value || 1) * 100)}%` }} /></span>
                <span className="num">{$.full(c.value)}</span><span className="muted num rank-pct">{Math.round(c.value / spend * 100)}%</span>
              </div>
            ))}
          </div>
          {month !== 'all' && (() => {
            const present = new Set(cats.map(c => c.name))
            const missing = [...catAvg.entries()].filter(([n, v]) => !present.has(n) && v >= 20).sort((a, b) => b[1] - a[1]).slice(0, Math.max(0, 6 - cats.length))
            return missing.length > 0 && (
              <div className="not-yet">
                <p className="not-yet-h">Not seen yet this period · what each usually costs a month</p>
                {missing.map(([n, v]) => <div className="not-yet-row" key={n}><span className="lg" style={{ '--c': catColor(n) } as CSSProperties}>{n}</span><span className="muted num">{$.full(v)}</span></div>)}
              </div>
            )
          })()}
        </div>

        <div className="card c8">
          <h3>Spending pace</h3>
          <div className="sub">{paceRes ? `${fmtMonth(paceRes.month, true)}, spending added up day by day${paceRes.prevMonth ? `, against ${fmtMonth(paceRes.prevMonth, true)}` : ''}` : 'No data yet'}</div>
          {paceRes && (
            <>
              <div className="stats">
                <div className="stat"><span>{paceRes.isCurrent ? `So far, to day ${paceRes.day}` : 'Month total'}</span><b>{$.full(paceRes.spent)}</b><small>net of refunds</small></div>
                {paceRes.prevMonth && paceRes.prevSameDay != null && paceRes.isCurrent && (
                  <div className="stat"><span>Last month by day {paceRes.day}</span><b>{$.full(paceRes.prevSameDay)}</b><small className={paceRes.spent - paceRes.prevSameDay > 0 ? 'down' : 'up'}>{paceRes.spent - paceRes.prevSameDay >= 0 ? '+' : '−'}{$.full(Math.abs(paceRes.spent - paceRes.prevSameDay))} {paceRes.spent - paceRes.prevSameDay > 0 ? 'ahead' : 'behind'}</small></div>
                )}
                {paceRes.prevTotal != null && <div className="stat"><span>Last month in total</span><b>{$.full(paceRes.prevTotal)}</b><small>{fmtMonth(paceRes.prevMonth!, true)}</small></div>}
                {paceRes.finishAtPrevPace != null && <div className="stat"><span>Likely finish</span><b>{$.full(paceRes.finishAtPrevPace)}</b><small>if the rest looks like last month</small></div>}
              </div>
              <ResponsiveContainer width="100%" height={200}>
                <AreaChart data={paceRes.rows}>
                  <CartesianGrid stroke="var(--line)" vertical={false} />
                  <XAxis dataKey="day" stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={12} interval={4} />
                  <YAxis tickFormatter={$.compact} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={12} width={56} tickCount={4} />
                  <Tooltip content={<Tip fmt={$.full} />} />
                  {paceRes.isCurrent && <ReferenceLine x={paceRes.day} stroke="var(--line-hover)" strokeDasharray="3 3" />}
                  {paceRes.prevMonth && <Area dataKey="prev" name={fmtMonth(paceRes.prevMonth, true)} type="monotone" stroke="var(--muted)" strokeDasharray="5 4" strokeWidth={2} fill="none" />}
                  <Area dataKey="cur" name={fmtMonth(paceRes.month, true)} type="monotone" stroke="var(--accent)" strokeWidth={2.5} fill="var(--accent)" fillOpacity={0.12} />
                </AreaChart>
              </ResponsiveContainer>
              {!paceRes.prevMonth && <div className="chart-note">No complete earlier month to compare with yet.</div>}
            </>
          )}
        </div>

        <div className="card c4">
          <h3>Insights</h3>
          <div className="sub">Calculated from your data</div>
          {insights.map((i, k) => <div className="insight" key={k}><div className="ic">{i.icon}</div><div>{i.text}</div></div>)}
        </div>

        </>}
        {tab === 'trends' && <>
        <div className="card c6">
          <h3>Savings rate</h3>
          <div className="sub">Share of income kept each month · your goal {Math.round((state.goals?.save ?? 0.2) * 100)}%</div>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={rateSeries.points}>
              <CartesianGrid stroke="var(--line)" vertical={false} />
              <XAxis dataKey="month" tickFormatter={m => fmtMonth(m)} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} />
              <YAxis domain={[-50, 100]} ticks={[...new Set([-50, 0, Math.round((state.goals?.save ?? 0.2) * 100), 50, 100])].sort((a, b) => a - b)} allowDataOverflow tickFormatter={v => `${v}%`} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} width={44} />
              <ReferenceLine y={Math.round((state.goals?.save ?? 0.2) * 100)} stroke="var(--good)" strokeDasharray="4 4" />
              <ReferenceLine y={0} stroke="var(--line-strong)" />
              <Tooltip content={({ active, payload }: any) => {
                const pt = active && payload?.[0]?.payload
                if (!pt) return null
                return (
                  <div className="tip">
                    <div className="tip-title">{fmtMonth(pt.month, true)}</div>
                    {pt.raw == null ? <div className="muted tiny">Not enough income yet to work out a rate</div>
                      : <div className="tip-row"><span className="tip-name">Savings rate</span><b className="tip-val">{pt.raw}%</b></div>}
                    {pt.status === 'capped_high' && <div className="muted tiny">Drawn at 100%: more came in than you spent</div>}
                    {pt.status === 'capped_low' && <div className="muted tiny">Drawn at −50%</div>}
                  </div>
                )
              }} />
              <Line dataKey="rate" name="Savings rate" type="monotone" stroke="var(--accent)" strokeWidth={2.5} connectNulls={false} dot={{ r: 4, fill: 'var(--s1)', strokeWidth: 2 }} />
            </LineChart>
          </ResponsiveContainer>
          {rateSeries.notes.length > 0 && <ul className="notes">{rateSeries.notes.map(n => <li key={n} className="muted tiny">{n}</li>)}</ul>}
        </div>

        <div className="card c6">
          <h3>Category trends</h3>
          <div className="sub">Monthly spending by your top categories</div>
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={trend}>
              <CartesianGrid stroke="var(--line)" vertical={false} />
              <XAxis dataKey="month" tickFormatter={m => fmtMonth(m)} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} />
              <YAxis tickFormatter={$.compact} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} width={56} />
              <Tooltip content={<Tip fmt={$.full} />} />
              {[...top, 'Everything else'].map((c, i, a) => <Bar key={c} dataKey={c} stackId="a" fill={catColor(c)} radius={i === a.length - 1 ? [4, 4, 0, 0] : 0} />)}
            </BarChart>
          </ResponsiveContainer>
          <div className="key">{[...top, 'Everything else'].map(c => <span key={c} className="lg" style={{ '--c': catColor(c) } as CSSProperties}>{c}</span>)}</div>
        </div>

        <div className="card c12">
          <h3>Daily spending</h3>
          <div className="sub">What you spent each day. Highlighted days were unusually big.</div>
          <div className="stats">
            <div className="stat"><span>Total</span><b>{$.full(dstats.total)}</b><small>{dstats.days} days</small></div>
            <div className="stat"><span>Average day</span><b>{$.full(dstats.avg)}</b><small>typical spending day {$.full(dstats.median)}</small></div>
            <div className="stat"><span>Biggest day</span><b>{dstats.peak ? $.full(dstats.peak.value) : '–'}</b><small>{dstats.peak ? fmtDay(dstats.peak.date) : ''}</small></div>
            <div className="stat"><span>No spend days</span><b>{dstats.noSpendDays}</b><small>{dstats.bigDays} big day{dstats.bigDays === 1 ? '' : 's'}</small></div>
          </div>
          <ResponsiveContainer width="100%" height={220}>
            <ComposedChart data={daily} barCategoryGap={1}>
              <CartesianGrid stroke="var(--line)" vertical={false} />
              <XAxis dataKey="date" tickFormatter={fmtDay} minTickGap={48} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={12} />
              <YAxis domain={[0, Math.ceil(dailyCap)]} allowDataOverflow tickFormatter={$.compact} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={12} width={56} tickCount={4} />
              <Tooltip cursor={{ fill: 'var(--cursor)' }} content={<Tip fmt={$.full} />} />
              <Bar dataKey="value" name="Spent" radius={[2, 2, 0, 0]} maxBarSize={12}>
                {daily.map(d => <Cell key={d.date} fill={dstats.median > 0 && d.value > dstats.median * 4 ? 'var(--accent)' : 'var(--chart-muted)'} />)}
              </Bar>
              <Line dataKey="avg7" name="7 day average" type="monotone" stroke="var(--chart-line)" strokeWidth={2} dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
          <div className="key"><span className="lg" style={{ '--c': 'var(--chart-muted)' } as CSSProperties}>Typical day</span><span className="lg" style={{ '--c': 'var(--accent)' } as CSSProperties}>Big day, 4 times a typical day or more</span><span className="lg" style={{ '--c': 'var(--chart-line)' } as CSSProperties}>7 day average</span></div>
          {dailyClipped && <div className="chart-note">The scale stops at {$.full(Math.ceil(dailyCap))} so ordinary days stay readable. The biggest day, {fmtDay(dstats.peak!.date)}, was {$.full(dstats.peak!.value)} and runs off the top.</div>}
        </div>

        <div className="card c6">
          <h3>Spending by weekday</h3>
          <div className="sub">Which days cost you most</div>
          <div className="fill-chart"><ResponsiveContainer width="100%" height="100%">
            <BarChart data={weekdaySpend(scoped)} margin={{ top: 20, right: 0, left: 0, bottom: 0 }}>
              <XAxis dataKey="day" stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} />
              <Tooltip content={<Tip fmt={$.full} />} />
              <Bar dataKey="value" name="Spent" fill="var(--chart-accent)" radius={[6, 6, 2, 2]} maxBarSize={44} label={{ position: 'top', fill: 'var(--muted)', fontSize: 11, formatter: (v: unknown) => (typeof v === 'number' && v > 0 ? (v >= 1000 ? $.compact(v) : $.full(Math.round(v)).replace(/\.0+$/, '')) : '') }} />
            </BarChart>
          </ResponsiveContainer></div>
        </div>

        <div className="card c6">
          <h3>Daily spend heatmap</h3>
          <div className="sub">{month !== 'all' ? 'Each square is a day; deeper green means more spent' : 'Each square is a day; deeper green means more spent'}</div>
          <Heat txns={scoped} fmt={$.full} month={month} />
        </div>

        </>}
        {tab === 'breakdown' && <>
        <div className="card c6">
          <h3>Top merchants</h3>
          <div className="sub">Where you spend the most</div>
          {merchants.map(m => (
            <div key={m.name} style={{ marginBottom: 9 }}>
              <div style={{ display: 'flex', gap: 8 }}><span className="grow">{m.name} <span className="muted">· {m.count} payment{m.count === 1 ? '' : 's'}</span></span><span className="num">{$.full(m.total)}</span></div>
              <div className="bar"><i style={{ width: `${m.total / merchants[0].total * 100}%` }} /></div>
            </div>
          ))}
        </div>

        <div className="card c6">
          <h3>Biggest single purchases</h3>
          <div className="sub">Largest payments, excluding recurring bills</div>
          {biggest.map((t, i) => (
            <div className="big" key={t.id}>
              <span className="rank">{String(i + 1).padStart(2, '0')}</span>
              <div className="grow"><div className="ell">{merchantOf(t.description)}</div><div className="muted tiny">{fmtDay(t.date)} · {t.category}</div></div>
              <span className="num">{$.full(spendOf(t))}</span>
            </div>
          ))}
        </div>

        <div className="card c6">
          <h3>Recurring payments</h3>
          <div className="sub">{rec.length ? `≈ ${$.full(recTotal)} / month` : 'Needs 2+ months of data'}</div>
          {rec.slice(0, 7).map(r => (
            <div className="row" style={{ display: 'flex', gap: 8, padding: '5px 0' }} key={r.name}>
              <span className="grow lg" style={{ '--c': catColor(r.category) } as CSSProperties}>{r.name}</span><span className="muted">{r.months} mo</span><span className="num">{$.full(r.avg)}</span>
            </div>
          ))}
        </div>

        <div className="card c6">
          <h3>Income sources</h3>
          <div className="sub">What's coming in</div>
          {incomeCats.length ? incomeCats.map(c => (
            <div key={c.name} style={{ marginBottom: 10 }}>
              <div className="row" style={{ display: 'flex' }}><span className="grow">{c.name}</span><span className="num">{$.full(c.value)}</span></div>
              <div className="bar"><i style={{ width: `${c.value / income * 100}%`, background: catColor(c.name) }} /></div>
            </div>
          )) : <div className="muted">No income in this period.</div>}
          {incomeCats.length > 0 && <div className="inc-sum">
            <div><span>This period</span><b className="num">{$.full(income)}</b></div>
            <div><span>Average month</span><b className="num">{$.full(months.reduce((a, m) => a + m.income, 0) / Math.max(1, months.filter(m => !m.partial).length || months.length))}</b></div>
            <div><span>Kept</span><b className={`num${saved < 0 ? ' down' : ''}`}>{saved < 0 ? '-' : ''}{$.full(Math.abs(saved))}</b></div>
          </div>}
          {incomeCats.length > 0 && <div className="inc-latest">
            <p className="not-yet-h">Latest money in</p>
            {scoped.filter(t => t.amount > 0 && incomeCats.some(c => c.name === t.category)).sort((a, b) => (b.date > a.date ? 1 : -1)).slice(0, 4).map(t => (
              <div className="inc-row" key={t.id}><span className="tl-time">{fmtDay(t.date)}</span><span className="ell">{merchantOf(t.description) || t.description}</span><b className="num">{$.full(t.amount)}</b></div>
            ))}
          </div>}
        </div>

        </>}
        {tab === 'transactions' && <>
        {payees.length > 0 && (
          <div className="card c12" id="payees">
            <h3>People you send money to</h3>
            <div className="sub">Interac transfers. Tell SpendLens which are spending, which paid you back, and which are just your own other accounts</div>
            <Payees payees={payees} fmt={$.full} onSet={setPayee} />
          </div>
        )}

        <div className="card c12">
          <div className="card-head">
            <div><h3>Transactions</h3>
              <div className="sub">Change a category and every matching merchant updates, and it is remembered for future uploads.</div></div>
            <AddTxn home={home} accounts={[...new Set(bank.items.flatMap(i => i.accounts.map(a => accountLabel(i, a.id))))]} onAdd={t => { setState(s => ({ ...s, txns: [t, ...s.txns] })); setMonth(t.date.slice(0, 7)); say('Transaction added') }} />
          </div>
          <Table onRemove={t => { setState(s => ({ ...s, txns: s.txns.filter(x => x.id !== t.id), removedManual: [...new Set([...(s.removedManual ?? []), t.id])] })); say('Transaction removed') }} txns={scopedAll} fmt={$.full} currency={currency} home={home} rates={rates} onCat={recat} bills={bills} onBill={t => setBillFor(txns.find(x => x.id === t.id) ?? t)} splitCell={splitCell} />
        </div>

        <div className="card c12" id="quality">
          <h3>How these numbers are calculated</h3>
          <div className="sub">Import checks and accounting rules</div>
          <div className="qa">
            <div>
              <div className="qh">Import report</div>
              {imports.map(r => <ReportRow key={r.file} r={r} />)}
              {bank.items.map(i => (
                <div className="rep" key={i.id}>
                  <div className="grow"><div className="ell"><b>{i.institution.name}</b></div>
                    <div className="muted tiny">{i.accounts.length} account{i.accounts.length === 1 ? '' : 's'} · {i.count} transactions · synced {ago(i.lastSync)}</div></div>
                  <span className={`tag ${i.status === 'ok' ? 'ok' : 'warn'}`}>{i.status === 'ok' ? 'connected' : i.status.replace('_', ' ')}</span>
                </div>
              ))}
            </div>
            <div>
              <div className="qh">Rules</div>
              <ul className="rules">
                <li><b>Income</b> is money in from salary and other income sources.</li>
                <li><b>Spending</b> is money out, net of refunds, so a refund reduces spending instead of inflating income.</li>
                <li><b>Paid me back</b> is money someone owed you. It reduces spending the same way, because what you paid for them was counted when you paid it.</li>
                <li><b>Investments</b> ({$.full(summarize(base).invested)} overall) count as saved, not spent.</li>
                <li><b>Transfers</b> between your own accounts ({transfers.length} rows, {$.full(transfers.reduce((a, t) => a + Math.abs(t.amount), 0) / 2)} moved) are excluded to avoid double counting.</li>
                <li><b>Credit card payments</b> count as spending only when that card is not connected. When it is, the card's purchases are counted instead.</li>
                <li><b>Averages</b> use the real calendar span of your data, so partial months don't skew them.</li>
                {sum.refunds > 0 && <li><b>{$.full(sum.refunds)}</b> of refunds were netted against spending in this period.</li>}
              </ul>
            </div>
          </div>
        </div>
        </>}
      </div></main>
      <Footer />
      {toast && <div className="toast">{toast}</div>}
      <Accounts open={accounts} onClose={() => { setAccounts(false); bank.clearSignin() }} bank={bank} fmt={$.full} txns={txns} swCsv={state.swCsv ?? null} onSwCsv={setSwCsv} />
      <Assistant open={chat} onClose={() => setChat(false)} txns={fxRes.txns} data={{ txns, rules, customCategories }} onData={d => setState(s => ({ ...s, txns: d.txns, rules: d.rules, customCategories: d.customCategories }))} currency={currency} apiKey={apiKey} setApiKey={k => setState(s => ({ ...s, apiKey: k }))} />
      {billFor && <Bills key={billFor.id} txn={billFor} bill={bills[billFor.id]} apiKey={apiKey} currency={currency} onSave={b => saveBill(billFor.id, b)} onClose={() => setBillFor(null)} />}
    </div>
  )
}

const delta = (cur: number, prev: number, goodUp: boolean) => {
  if (!prev) return ''
  const d = (cur - prev) / prev
  const good = goodUp ? d >= 0 : d <= 0
  void good
  return `${d >= 0 ? '+' : '−'}${Math.abs(Math.round(d * 100))}% vs last month`
}

type Section = 'overview' | 'trends' | 'breakdown' | 'transactions'
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'trends', label: 'Trends' },
  { id: 'breakdown', label: 'Breakdown' },
  { id: 'transactions', label: 'Transactions' },
]

type View = 'spending' | 'split' | 'investments' | 'markets' | 'trading' | 'couch' | 'trips' | 'admin'
const SIDE_ITEMS = ([
  { id: 'spending', label: 'Spending', short: 'Spend', icon: <House size={18} /> },
  { id: 'split', label: 'Split', icon: <UsersThree size={18} /> },
  { id: 'investments', label: 'Investments', short: 'Invest', icon: <ChartLineUp size={18} /> },
  { id: 'markets', label: 'Markets', icon: <Storefront size={18} /> },
  { id: 'trading', label: 'Trading', icon: <Robot size={18} /> },
  { id: 'couch', label: 'Couch Investor', short: 'Couch', icon: <CouchIcon size={18} /> },
  { id: 'trips', label: 'Trips', icon: <AirplaneTilt size={18} /> },
  { id: 'admin', label: 'Admin', icon: <GearSix size={18} /> },
] as { id: View; label: string; short?: string; icon: React.ReactNode }[]).filter(i => i.id !== 'trips' || hasTrips)

/** A glass pill that glides to the active item and briefly stretches across both (the liquid motion of the nav demos). */
function useSlide<T extends HTMLElement>(axis: 'x' | 'y') {
  const box = useRef<T>(null)
  const pill = useRef<HTMLSpanElement>(null)
  const last = useRef<{ a: number; b: number } | null>(null)
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    const nav = box.current, el = pill.current
    if (!nav || !el) return
    const set = (from: number, to: number) => {
      if (axis === 'y') { el.style.top = from + 'px'; el.style.height = to - from + 'px' } else { el.style.left = from + 'px'; el.style.width = to - from + 'px' }
    }
    const place = (animate: boolean) => {
      const target = nav.querySelector<HTMLElement>('[role="tab"].on')
      if (!target) { el.style.opacity = '0'; return }
      // a scrolling row (the months on a phone) keeps the open item in view
      if (axis === 'x' && nav.scrollWidth > nav.clientWidth + 1) {
        const l = target.offsetLeft, r = l + target.offsetWidth
        if (l < nav.scrollLeft || r > nav.scrollLeft + nav.clientWidth) nav.scrollTo({ left: Math.max(0, r - nav.clientWidth + 16), behavior: animate && last.current && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' })
      }
      const a = axis === 'y' ? target.offsetTop : target.offsetLeft
      const b = a + (axis === 'y' ? target.offsetHeight : target.offsetWidth)
      const prev = last.current
      if (prev && prev.a === a && prev.b === b) { set(a, b); return }
      last.current = { a, b }
      clearTimeout(timer.current)
      el.style.opacity = '1'
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
      if (!animate || !prev || reduced) { el.style.transition = 'none'; set(a, b); return }
      el.style.transition = 'top 280ms var(--ease), height 280ms var(--ease), left 280ms var(--ease), width 280ms var(--ease)'
      set(Math.min(prev.a, a), Math.max(prev.b, b)) // stretch over both items…
      timer.current = window.setTimeout(() => { el.style.transition = 'top 420ms var(--spring), height 420ms var(--spring), left 420ms var(--spring), width 420ms var(--spring)'; set(a, b) }, 170) // …then settle on the new one
    }
    place(true)
    const onResize = () => place(false)
    addEventListener('resize', onResize)
    return () => removeEventListener('resize', onResize)
  })
  return { box, pill }
}

function SideTabs({ view, onSwitch, consent }: { view: View; onSwitch: (v: View) => void; consent: boolean }) {
  const { box, pill } = useSlide<HTMLElement>('y')
  return (
    <nav ref={box} className="pills noprint" role="tablist" aria-orientation="vertical" aria-labelledby="side-pages">
      <span ref={pill} className="tab-pill" aria-hidden="true" />
      {SIDE_ITEMS.map(i => (
        <button key={i.id} role="tab" aria-selected={view === i.id} className={view === i.id ? 'on' : ''} onClick={() => onSwitch(i.id)}>
          {i.icon}<span>{i.label}</span>{i.id === 'investments' && consent && <i className="tab-dot" title="Needs your permission" />}
        </button>
      ))}
    </nav>
  )
}

const SECTION_ICONS: Record<Section, React.ReactNode> = {
  overview: <SquaresFour size={18} />, trends: <ChartLineUp size={18} />, breakdown: <ChartPieSlice size={18} />, transactions: <ListBullets size={18} />,
}

/** Floating capsule on the left: the dashboard sections, the active one a solid white circle, names as tooltips. */
function SectionRail({ tab, onGo, badge }: { tab: Section; onGo: (s: Section) => void; badge: number }) {
  const { box, pill } = useSlide<HTMLElement>('y')
  return (
    <nav ref={box} className="rail noprint" role="tablist" aria-label="Dashboard section">
      <span ref={pill} className="rail-pill" aria-hidden="true" />
      {SECTIONS.map(s => (
        <button key={s.id} role="tab" aria-selected={tab === s.id} aria-label={s.label} data-tip={s.label} className={tab === s.id ? 'on' : ''} onClick={() => onGo(s.id)}>
          {SECTION_ICONS[s.id]}{s.id === 'transactions' && badge > 0 && <i className="rail-badge">{badge}</i>}
        </button>
      ))}
    </nav>
  )
}

/** Cross-fade a page or section change with the View Transitions API where supported (instant otherwise, and with reduced motion). */
function fade(update: () => void) {
  const d = document as Document & { startViewTransition?: (cb: () => void) => unknown }
  if (!d.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) { update(); return }
  d.startViewTransition(() => flushSync(update))
}

/** Goals: targets you set as a share of income, each with where you are, the gap in money and what it means. */
const GOAL_DEFAULTS: Record<string, number> = { save: 0.2, invest: 0.1 }
function Goals({ income, saved, invested, period, fmt, goals, onSet }: { income: number; saved: number; invested: number; period: string; fmt: (n: number) => string; goals: Record<string, number>; onSet: (k: string, v: number) => void }) {
  const rows = [
    { key: 'save', label: 'Keep of what you earn', amount: saved },
    { key: 'invest', label: 'Invest of what you earn', amount: invested },
  ]
  return (
    <div className="card c4 goals">
      <div className="card-head"><div><h3>Goals</h3><div className="sub">{period} · tap a goal to change it</div></div></div>
      {rows.map(r => <GoalRow key={r.key} label={r.label} target={goals[r.key] ?? GOAL_DEFAULTS[r.key]} amount={r.amount} income={income} fmt={fmt} onSet={v => onSet(r.key, v)} />)}
    </div>
  )
}

function GoalRow({ label, target, amount, income, fmt, onSet }: { label: string; target: number; amount: number; income: number; fmt: (n: number) => string; onSet: (v: number) => void }) {
  const [editing, setEditing] = useState(false)
  const pct = (n: number) => `${Math.round(n * 100)}%`
  const share = income > 0 ? amount / income : null
  const met = share != null && share >= target
  const over = amount < 0
  // the track runs from 0 to a little past the goal (or the value, if it is further), with the goal marked
  const top = Math.max(target * 1.5, share ?? 0, 0.01)
  const fill = share != null && share > 0 ? Math.min(1, share / top) : 0
  const gap = share != null ? (target - share) * income : 0
  const state = income <= 0 ? 'none' : over ? 'over' : met ? 'met' : 'short'
  const commit = (raw: string) => { const v = parseFloat(raw); if (isFinite(v) && v >= 0 && v <= 100) onSet(v / 100); setEditing(false) }
  return (
    <div className={`goal2 ${state}`}>
      <div className="g-top">
        <span className="g-label">{label}</span>
        {editing
          ? <label className="g-edit">Goal <input type="number" inputMode="decimal" min={0} max={100} step={1} defaultValue={Math.round(target * 100)} autoFocus onFocus={e => e.currentTarget.select()} aria-label={`${label}: goal in percent`}
              onBlur={e => commit(e.currentTarget.value)} onKeyDown={e => { if (e.key === 'Enter') commit(e.currentTarget.value); if (e.key === 'Escape') setEditing(false) }} />%</label>
          : <button className="g-target" onClick={() => setEditing(true)} title="Change this goal"><Target size={14} /> Goal {pct(target)}</button>}
      </div>
      <div className="g-figure">
        <b className="num">{state === 'none' ? '–' : state === 'over' ? <CountUp value={`-${fmt(-amount)}`} /> : <CountUp value={pct(share!)} />}</b>
        <span className="g-of">{state === 'none' ? 'no income yet this period' : state === 'over' ? 'more out than in' : `of ${fmt(income)} income`}</span>
      </div>
      <div className="g-track" role="img" aria-label={state === 'none' ? 'No income to measure against' : `${state === 'over' ? 'Below zero' : pct(share!)} against a goal of ${pct(target)}`}>
        <i className="g-fill" style={{ width: `${fill * 100}%` }} />
        <i className="g-mark" style={{ left: `${target / top * 100}%` }} />
      </div>
      <p className="g-status">
        {state === 'met' && <><CheckCircle size={16} weight="fill" /> Goal met{share! - target >= 0.01 ? `, ${Math.round((share! - target) * 100)} points above` : ''}</>}
        {state === 'short' && <><Target size={16} /> {fmt(gap)} more reaches {pct(target)}</>}
        {state === 'over' && <><WarningCircle size={16} /> Spending passed income by {fmt(-amount)}</>}
        {state === 'none' && <>Goals start counting once income arrives</>}
      </p>
    </div>
  )
}

/** Money in against money out: the month either balances in the black or tips into the red. */
function Balance({ income, spend, fmt }: { income: number; spend: number; fmt: (n: number) => string }) {
  const top = Math.max(income, spend, 1), kept = income - spend
  return (
    <div className="balance" role="img" aria-label={`Money in ${fmt(income)}, money out ${fmt(spend)}: ${kept >= 0 ? `kept ${fmt(kept)}` : `${fmt(-kept)} more out than in`}`}>
      <div className="bal-row"><span>In</span><div className="bal-track"><i className="bal-in" style={{ width: `${income / top * 100}%` }} /></div><b className="num">{fmt(income)}</b></div>
      <div className="bal-row"><span>Out</span><div className="bal-track"><i className="bal-out" style={{ width: `${spend / top * 100}%` }} /></div><b className="num">{fmt(spend)}</b></div>
      <p className="bal-verdict">{kept >= 0 ? <>Kept <b className="num">{fmt(kept)}</b> of what came in</> : <><b className="num">{fmt(-kept)}</b> more went out than came in</>}</p>
    </div>
  )
}

/** True while a media query matches (used to give charts more height on big screens). */
function useMedia(q: string) {
  return useSyncExternalStore(cb => { const m = matchMedia(q); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb) }, () => matchMedia(q).matches, () => false)
}

const fmtDay = (d: string) => { const x = new Date(d + 'T00:00:00'); return isNaN(+x) ? d : x.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) }

/** Phone navigation: a floating glass bar, the active tab lifted into a glowing bubble. */
function BottomBar({ view, onSwitch, consent }: { view: View; onSwitch: (v: View) => void; consent: boolean }) {
  const { box, pill } = useSlide<HTMLElement>('x')
  return createPortal(
    <nav ref={box} className="bottom-bar noprint" role="tablist" aria-label="Section">
      <span ref={pill} className="tab-pill" aria-hidden="true" />
      {SIDE_ITEMS.map(i => (
        <button key={i.id} role="tab" aria-selected={view === i.id} className={view === i.id ? 'on' : ''} onClick={() => onSwitch(i.id)}>
          <span className="bb-ic">{i.icon}{i.id === 'investments' && consent && <i className="tab-dot" />}</span><span className="bb-l">{i.short ?? i.label}</span>
        </button>
      ))}
    </nav>,
    document.body,
  )
}

function Header({ children, currency, setCurrency, tabs, landing }: { children?: React.ReactNode; currency: string; setCurrency: (c: string) => void; tabs?: React.ReactNode; landing?: boolean }) {
  const [open, setOpen] = useState(false)
  // while the full-screen menu is open: the page behind must not scroll, and Escape closes it
  useEffect(() => {
    if (!open) return
    const root = document.documentElement, prev = root.style.overflow
    root.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    addEventListener('keydown', onKey)
    return () => { root.style.overflow = prev; removeEventListener('keydown', onKey) }
  }, [open])
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      {!landing ? (
      <header className="side noprint">
        <a className="side-brand" href="#/" aria-label="SpendLens home"><span className="mark"><Wallet size={16} weight="bold" /></span><span className="wordmark">SpendLens</span></a>
        {tabs && <div className="side-nav"><span className="side-label" id="side-pages">Pages</span>{tabs}</div>}
        <div className="side-foot">
          {children}
          <PrivacyToggle />
          <ThemeToggle />
          <select className="noprint cur" value={currency} onChange={e => setCurrency(e.target.value)} aria-label="Currency">{CURRENCIES.map(c => <option key={c}>{c}</option>)}</select>
        </div>
      </header>
      ) : (
      <header className={`nav${open ? ' open' : ''} top`}>
        <a className="brand" href="#/" aria-label="SpendLens home"><div className="logo"><Wallet size={16} weight="bold" /></div><span className="brand-txt"><b>SpendLens</b><small>Personal finance</small></span></a>
        <button className="menu-btn noprint" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen(o => !o)}><span /><span /></button>
        <div className="controls" onClick={e => { if ((e.target as HTMLElement).closest('button, a')) setOpen(false) }}>
          {tabs}
          {landing && <nav className="nav-links" aria-label="Page sections"><a href="#features">Features</a><a href="#how">How it works</a><a href="#faq">FAQ</a></nav>}
          {children}
          {!landing && <PrivacyToggle />}
          <ThemeToggle />
          {!landing && <select className="noprint" value={currency} onChange={e => setCurrency(e.target.value)} aria-label="Currency">{CURRENCIES.map(c => <option key={c}>{c}</option>)}</select>}
        </div>
      </header>
      )}
    </>
  )
}

const PAYEE_OPTIONS: [string, string][] = [['Person Transfers', 'Counts as spending'], [PAID_BACK, 'Paid me back what they owed'], ['Transfers', 'My own account (ignore)'], ['Housing', 'Rent / Housing']]
function Payees({ payees, fmt, onSet }: { payees: { key: string; name: string; sent: number; received: number; n: number; cat: string }[]; fmt: (n: number) => string; onSet: (key: string, cat: string) => void }) {
  const [all, setAll] = useState(false)
  const shown = all ? payees : payees.slice(0, 8)
  const fixed = new Set(PAYEE_OPTIONS.map(o => o[0]))
  return (
    <>
      <div className="tablewrap"><table className="payees">
        <thead><tr><th>Person</th><th className="r">Sent</th><th className="r">Received</th><th className="r">Count</th><th>Treat as</th></tr></thead>
        <tbody>{shown.map(p => (
          <tr key={p.key}>
            <td><b>{p.name}</b></td>
            <td className="r num">{p.sent ? fmt(p.sent) : '–'}</td>
            <td className="r num up">{p.received ? fmt(p.received) : '–'}</td>
            <td className="r num muted">{p.n}<span className="pn-l"> transfer{p.n === 1 ? '' : 's'}</span></td>
            <td><select aria-label={`Treat transfers to ${p.name} as`} value={p.cat} onChange={e => onSet(p.key, e.target.value)} className={p.cat === 'Person Transfers' ? 'needs' : ''}>
              {PAYEE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              {CATEGORIES.filter(c => !fixed.has(c.name)).map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select></td>
          </tr>))}</tbody>
      </table></div>
      {payees.length > 8 && <button className="btn" style={{ marginTop: 10 }} onClick={() => setAll(v => !v)}>{all ? 'Show fewer' : `Show all ${payees.length}`}</button>}
    </>
  )
}

function Trust({ imports, banks, onOpen }: { imports: ImportReport[]; banks: number; onOpen: () => void }) {
  const checked = imports.reduce((a, r) => a + r.checked, 0)
  const matched = imports.reduce((a, r) => a + r.matched, 0)
  const skipped = imports.reduce((a, r) => a + r.skipped, 0)
  const ok = checked > 0 && matched === checked && skipped === 0
  if (banks > 0 && imports.length === 0) return <button className="tag ok" onClick={onOpen} title="How these numbers are calculated"><ShieldCheck size={12} /> Synced directly from your bank</button>
  return (
    <button className={`tag ${ok ? 'ok' : checked ? 'warn' : ''}`} onClick={onOpen} title="How these numbers are calculated">
      <ShieldCheck size={12} />
      {checked > 0 ? `${matched}/${checked} rows reconcile with your balance` : 'No balance column to verify'}
      {skipped > 0 && ` · ${skipped} rows skipped`}
    </button>
  )
}

function ReportRow({ r }: { r: ImportReport }) {
  const ok = r.checked > 0 && r.matched === r.checked
  return (
    <div className="rep">
      <div className="grow"><div className="ell"><b>{r.file}</b></div>
        <div className="muted tiny">{r.rows} transactions · {r.from} → {r.to}{r.duplicates ? ` · ${r.duplicates} already imported` : ''}{r.skipped ? ` · ${r.skipped} unreadable rows skipped` : ''}</div></div>
      <span className={`tag ${ok ? 'ok' : r.checked ? 'warn' : ''}`}>{r.checked ? `${r.matched}/${r.checked} match balance` : 'unverified'}</span>
    </div>
  )
}

/** A live Splitwise (API key) connection wins; otherwise the CSV you imported. */
const swSource = (api: SwPayload | null | undefined, csv: SwCsv | undefined): SwPayload | null => (api?.connected ? api : csv?.records.length ? { connected: true, name: csv.name, records: csv.records } : null)

/** Counts a formatted amount up from zero (keeps its currency symbol, separators and decimals). */

/** A total: label, figure, what it compares to, and its monthly history with the open period marked. */
function Kpi({ cls, label, value, sub, spark, at, tone }: { spark?: number[]; at?: number; tint?: string; cls: string; label: string; icon?: React.ReactNode; value: string; sub?: string; tone?: 'up' | 'down' }) {
  return (
    <div className={`kpi ${cls}`}>
      <div className="label">{label}</div>
      <div className={`val num${tone === 'down' ? ' down' : ''}`}><CountUp value={value} /></div>
      <div className="kpi-sub">{sub || '\u00a0'}</div>
      {spark && spark.length > 1 && <Spark data={spark} at={at} />}
    </div>
  )
}

/** A small line of the monthly values; the open month is a dot. Drawn in once on load. */
function Spark({ data, at }: { data: number[]; at?: number }) {
  const w = 100, h = 32, min = Math.min(0, ...data), max = Math.max(0, ...data), span = max - min || 1
  const pts = data.map((v, i) => [i / (data.length - 1) * w, h - 3 - (v - min) / span * (h - 6)])
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' ')
  const dot = pts[at != null && at >= 0 && at < pts.length ? at : pts.length - 1]
  return (
    <div className="spark-box" aria-hidden="true">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <path className="spark-area" d={`${d} L${w} ${h} L0 ${h} Z`} />
        <path className="spark-path" d={d} />
      </svg>
      <i className="spark-dot" style={{ left: `${dot[0]}%`, top: `${dot[1] / h * 100}%` }} />
    </div>
  )
}

function Heat({ txns, fmt, month }: { txns: Txn[]; fmt: (n: number) => string; month: string }) {
  const days = dailySpend(txns)
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const today = key(new Date())
  const max = Math.max(1, ...days.values())
  const tint = (v: number) => v ? { background: `color-mix(in srgb, var(--chart-accent) ${Math.round(22 + 78 * v / max)}%, var(--s3))` } : undefined
  // one month: a calendar with every day of it, days still to come drawn as outlines
  if (/^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split('-').map(Number)
    const first = new Date(y, m - 1, 1), n = new Date(y, m, 0).getDate()
    const cells: React.ReactNode[] = []
    for (let i = 0; i < first.getDay(); i++) cells.push(<span key={'p' + i} className="cal-pad" />)
    for (let d = 1; d <= n; d++) {
      const k = key(new Date(y, m - 1, d)), v = days.get(k) ?? 0, future = k > today
      cells.push(<span key={k} className={`cal-day${future ? ' future' : ''}${k === today ? ' today' : ''}${v ? ' spent' : ''}${v / max > 0.5 ? ' deep' : ''}`} style={tint(v)} title={`${fmtDay(k)}: ${future ? 'still to come' : fmt(v)}`}><b>{d}</b></span>)
    }
    return (
      <div className="cal" role="img" aria-label={`Spending by day in ${fmtMonth(month, true)}`}>
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((w, i) => <span key={i} className="cal-wd">{w}</span>)}
        {cells}
      </div>
    )
  }
  if (!days.size) return <p className="muted">No spending in this period.</p>
  const keys = [...days.keys()].sort()
  const start = new Date(keys[0] + 'T00:00:00'), end = new Date(keys[keys.length - 1] + 'T00:00:00')
  const cells: React.ReactNode[] = []
  for (let i = 0; i < start.getDay(); i++) cells.push(<i key={'p' + i} style={{ background: 'transparent' }} />)
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const k = key(d), v = days.get(k) ?? 0
    cells.push(<i key={k} title={`${fmtDay(k)}: ${fmt(v)}`} style={tint(v)} />)
  }
  return <div className="heat">{cells}</div>
}

function Table({ txns, fmt, currency, home, rates, onCat, bills, onBill, onRemove, splitCell }: { splitCell?: (t: Txn) => React.ReactNode; txns: Txn[]; fmt: (n: number) => string; currency: string; home: string; rates: Record<string, number>; onCat: (t: Txn, c: string) => void; bills: Record<string, Bill>; onBill: (t: Txn) => void; onRemove?: (t: Txn) => void }) {
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('')
  const [limit, setLimit] = useState(30)
  const [onlyBills, setOnlyBills] = useState(false)
  // search also looks at the items on attached bills, so "milk" finds the grocery run it was bought in
  const hit = (t: Txn, s: string) => t.description.toLowerCase().includes(s) || !!bills[t.id]?.items.some(i => i.name.toLowerCase().includes(s))
  const rows = useMemo(() => txns.filter(t => (!cat || t.category === cat) && (!onlyBills || bills[t.id]) && (!q || hit(t, q.toLowerCase()))), [txns, q, cat, bills, onlyBills]) // eslint-disable-line
  const billCount = useMemo(() => txns.filter(t => bills[t.id]).length, [txns, bills])
  return (
    <>
      <div className="tools noprint">
        <input type="search" placeholder="Search transactions or bill items…" value={q} onChange={e => setQ(e.target.value)} style={{ flex: 1, minWidth: 160 }} />
        <select aria-label="Filter by category" value={cat} onChange={e => setCat(e.target.value)}><option value="">All categories</option>{CATEGORIES.map(c => <option key={c.name}>{c.name}</option>)}</select>
        {billCount > 0 && <button className={`btn${onlyBills ? ' primary' : ''}`} onClick={() => setOnlyBills(v => !v)} title="Show only transactions with a bill attached"><Receipt size={16} />With bills ({billCount})</button>}
      </div>
      <div className="tablewrap"><table className="tx-table">
        <thead><tr><th>Date</th><th>Description</th><th>Category</th><th className="r">Amount</th><th className="noprint"><span className="sr-only">Bill</span></th></tr></thead>
        <tbody>{rows.slice(0, limit).map(t => (
          <tr key={t.id} className={`${isTransfer(t) ? 'dim' : ''}${(t.currency || home) !== home ? ' fx-row' : ''}`}>
            <td className="muted num" style={{ whiteSpace: 'nowrap' }}>{t.date}</td>
            <td>{t.description}{t.account && <span className="acct-tag">{t.account}</span>}{t.pending && <span className="tag mini warn">pending</span>}{splitCell?.(t)}{t.id.startsWith('manual:') && <><span className="tag mini">added by hand</span>{onRemove && <button type="button" className="icon rm-hand noprint" aria-label="Delete this transaction" title="Delete this transaction" onClick={() => { if (confirm(`Delete "${t.description}"?`)) onRemove(t) }}><Trash2 size={14} /></button>}</>}{isTransfer(t) && <span className="tag mini" title={t.covered === 'split' ? 'Handled in the Split tab: a repayment, or a purchase that was all for friends.' : t.covered ? 'You split this on Splitwise. Your share is counted on the Splitwise row instead.' : t.cardPaid ? 'This card is connected, so its purchases are counted instead of this bill payment.' : undefined}>{t.covered === 'split' ? 'split · not counted' : t.covered ? 'split · see Splitwise' : t.cardPaid ? 'card connected · purchases counted' : 'excluded'}</span>}{isRefund(t) && <span className="tag mini ok">{t.category === PAID_BACK ? 'paid back' : 'refund'}</span>}{(t.currency || home) !== home && <span className="tag mini warn" title={`Paid in ${t.currency}, not your home currency (${home})${rates[t.currency!] > 0 ? `. Converted at 1 ${t.currency} = ${+rates[t.currency!].toFixed(4)} ${home}` : '. No exchange rate yet, so it is left out of totals'}`}>{t.currency} · foreign</span>}</td>
            <td><select aria-label={`Category for ${merchantOf(t.description) || t.description}`} value={t.category} onChange={e => onCat(t, e.target.value)} style={{ borderColor: catColor(t.category), color: catColor(t.category) }}>
              {CATEGORIES.map(c => <option key={c.name} style={{ color: 'initial' }}>{c.name}</option>)}</select></td>
            <td className={`r num ${t.amount > 0 ? 'up' : ''}`}>{(() => {
              const nat = t.currency || home, conv = convertAmount(t, home, currency, rates), sign = t.amount > 0 ? '+' : '−'
              return <>
                {sign}{conv === null ? money(nat).full(Math.abs(t.amount)) : fmt(Math.abs(conv))}
                {conv === null && <span className="tag mini warn" title="No exchange rate for this currency yet">no rate</span>}
                {conv !== null && nat !== currency && <div className="fx-orig muted tiny">{money(nat).full(Math.abs(t.amount))} {nat}</div>}
              </>
            })()}</td>
            <td className="noprint bill-cell">{(() => { const b = bills[t.id]; const m = b && q && !t.description.toLowerCase().includes(q.toLowerCase()) ? b.items.find(i => i.name.toLowerCase().includes(q.toLowerCase())) : undefined
              if (t.id.startsWith('split:')) return null
              return <button className={`icon${b ? ' has-bill' : ''}`} onClick={() => onBill(t)} aria-label={b ? `View bill (${b.items.length} items)` : 'Attach a bill'} title={m ? `On the bill: ${m.name}` : b ? `${b.items.length} item${b.items.length === 1 ? '' : 's'} on the bill` : 'Attach a bill'}><Receipt size={16} weight={b ? 'fill' : 'regular'} /></button> })()}</td>
          </tr>))}</tbody>
      </table></div>
      <div className="muted noprint" style={{ marginTop: 10 }}>{Math.min(limit, rows.length)} of {rows.length}
        {limit < rows.length && <button className="btn" style={{ marginLeft: 10 }} onClick={() => setLimit(l => l + 100)}>Show more</button>}</div>
    </>
  )
}
