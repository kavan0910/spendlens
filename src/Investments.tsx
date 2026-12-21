import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Area, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Warning as AlertTriangle, ArrowSquareOut as ExternalLink, Info, Key as KeyRound, LinkSimple as Link2, Newspaper, ArrowsClockwise as RefreshCw, ShieldCheck, Sparkle as Sparkles } from '@phosphor-icons/react'
import Tip from './Tip'
import CountUp from './CountUp'
import { ago, invest } from './lib/bank'
import {
  allocation, applyQuotes, assess, cumulativeContributions, fixMislabelledCurrency, dcaStats, manualReturn, mergeSnapshots, monthlyFlows, plOf, positions, returns, summarize, toBase, trackedReturn, typeLabel, valueSeries,
  type AllocBy, type Rates,
} from './lib/invest'
import { completeText } from './lib/llm'
import { fmtMonth } from './lib/analytics'
import { momentum, priceRisk } from './lib/risk'
import { summarizeSentiment } from './lib/sentiment'
import { money } from './lib/store'
import type { BankHook } from './lib/useBank'
import { keyOf, useInvest, useMarket, useQuotes, useRates } from './lib/useInvest'
import { fig, maskText, usePrivacy } from './lib/privacy'

const PALETTE = ['var(--accent)', 'var(--good)', '#d9a441', '#6b8fb5', '#8a6a8a', '#b08968', '#8fa88a', '#c4673f', '#4f8a85', '#8fa04a', '#9a9486']
const pc = (x: number | null, d = 1) => (x == null ? '–' : `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)}%`)
const px = (n: number, ccy: string) => { try { return new Intl.NumberFormat('en-CA', { style: 'currency', currency: ccy || 'CAD', maximumFractionDigits: 2 }).format(n) } catch { return n.toFixed(2) } }
const sentCls = (l: string) => (l === 'Positive' ? 'ok' : l === 'Negative' ? 'bad' : '')

const SYSTEM = `You are a careful, plain-spoken investing analyst helping one person understand their own portfolio. Rules:
- This is education, not personalised financial advice. Never tell them to buy, sell or hold a specific security.
- Reason only from the data provided. If something is missing (cost basis, price history, news), say so instead of guessing.
- Headline sentiment is a crude word-based score of news titles; treat it as weak evidence and separate noise from signal.
Format (Markdown, under 300 words): "### Snapshot" (2 sentences), "### What stands out" (3 bullets), "### Risks to understand" (2-3 bullets), "### What the news is saying" (2 bullets, name holdings), "### Questions worth asking yourself" (3 bullets).`

export default function Investments({ bank, base, fx: fxUser, onRate, apiKey, onOpenAccounts, onOpenChat, netDeposits, onNetDeposit }: {
  bank: BankHook; base: string; fx: Rates; onRate: (ccy: string, value?: number) => void; apiKey: string; onOpenAccounts: () => void; onOpenChat: () => void
  netDeposits: Record<string, number>; onNetDeposit: (accountId: string, value: number | null) => void
}) {
  usePrivacy()
  const $ = money(base)
  const inv = useInvest(bank.linkVersion)
  const items = inv.data?.items
  const list = useMemo(() => items ?? [], [items])
  // currency pairs the accounts need (a US listed fund held in a CAD account)
  const pairs = useMemo(() => {
    const set = new Set<string>()
    for (const i of list) for (const a of i.accounts) for (const h of i.holdings) { const c = i.securities[h.securityId]?.currency; if (h.accountId === a.id && a.currency && c && c !== a.currency) set.add(`${c}>${a.currency}`) }
    return [...set].sort()
  }, [list])
  const marketRates = useRates(pairs)
  // Wealthsimple (via Plaid) labels US listed holdings with the account currency though their values are in USD: detect and correct
  const fixedRes = useMemo(() => fixMislabelledCurrency(list, marketRates), [list, marketRates])
  // rates: the one the broker itself used (reproduces its balance exactly) unless you entered your own
  const fx = useMemo(() => ({ ...fixedRes.implied, ...fxUser }), [fixedRes, fxUser])
  const basePos = useMemo(() => positions(fixedRes.items, marketRates), [fixedRes, marketRates])
  const quotes = useQuotes(basePos, list.length > 0)
  const priced = useMemo(() => applyQuotes(basePos, quotes.data?.quotes ?? null, quotes.fx), [basePos, quotes.data, quotes.fx])
  const pos = priced.positions
  const mkt = useMarket(pos, !!inv.data?.historyAvailable)
  const [by, setBy] = useState<AllocBy>('holding')
  const [ai, setAi] = useState<{ text: string; loading: boolean; error: string }>({ text: '', loading: false, error: '' })

  const today = new Date().toISOString().slice(0, 10)
  const hasHoldings = pos.length > 0
  const sum = useMemo(() => summarize(pos, base, fx), [pos, base, fx])
  const brokerSum = useMemo(() => summarize(basePos, base, fx), [basePos, base, fx])
  const brokerAsOf = useMemo(() => basePos.map(p => p.priceAsOf).filter((d): d is string => !!d).sort().pop() ?? null, [basePos])
  const clock = (ms: number | null) => (ms ? new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '')
  const pricing = (() => {
    const st = priced.stats, prov = quotes.data?.providers
    if (st.live > 0) return { cls: 'ok', text: `Live prices · ${st.live} of ${st.eligible} holdings · updated ${clock(quotes.updated)}` }
    if (st.priced > 0) return { cls: '', text: `Latest closing prices for ${st.priced} of ${st.eligible} holdings` }
    if (!prov || (!prov.finnhub && !prov.alphavantage)) return { cls: 'warn', text: `Prices from your broker${brokerAsOf ? ` (${brokerAsOf})` : ''} · add FINNHUB_KEY for live prices` }
    if (!prov.finnhub) return { cls: 'warn', text: `Broker prices${brokerAsOf ? ` (${brokerAsOf})` : ''} · add FINNHUB_KEY for live prices` }
    return { cls: 'warn', text: 'Live quotes unavailable right now · using broker prices' }
  })()
  const balances = useMemo(() => {
    let value = 0; const missing = new Set<string>()
    for (const a of list.flatMap(i => i.accounts)) { const v = a.balance == null ? 0 : toBase(a.balance, a.currency, base, fx); if (v === null) missing.add(a.currency ?? '?'); else value += v }
    return { value, missing: [...missing] }
  }, [list, base, fx])
  const residualTotal = useMemo(() => pos.filter(p => p.residual).reduce((a, p) => a + (toBase(p.value, p.currency, base, fx) ?? 0), 0), [pos, base, fx])
  const valueNow = hasHoldings ? sum.value : balances.value
  const txns0 = useMemo(() => list.flatMap(i => i.txns), [list])
  // currencies we still need a rate for: holdings/balances AND transactions (a USD deposit would otherwise vanish silently)
  const missingFx = useMemo(() => [...new Set([...(hasHoldings ? sum.missing : balances.missing), ...txns0.map(t => t.currency).filter((c): c is string => !!c && c !== base && !(fx[c] > 0))])], [hasHoldings, sum.missing, balances.missing, txns0, base, fx])
  // today's reference rate for any currency we still need
  const [suggest, setSuggest] = useState<Record<string, { rate: number; date: string }>>({})
  useEffect(() => {
    for (const c of missingFx) if (c && c !== base && !suggest[c]) invest.fx(c, base).then(r => setSuggest(prev => ({ ...prev, [c]: r }))).catch(() => { /* offline: manual entry still works */ })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingFx.join(','), base])

  const txns = useMemo(() => list.flatMap(i => i.txns), [list])
  const ret = useMemo(() => returns(txns, valueNow, today, base, fx), [txns, valueNow, today, base, fx])
  const flows = useMemo(() => monthlyFlows(txns, base, fx), [txns, base, fx])
  const dca = useMemo(() => dcaStats(txns, base, fx, today), [txns, base, fx, today])
  const snaps = useMemo(() => mergeSnapshots(list.map(i => i.snapshots)), [list])
  const series = useMemo(() => valueSeries(snaps, base, fx), [snaps, base, fx])
  const growth = useMemo(() => {
    const rows = new Map<string, { date: string; value?: number; contributed?: number }>()
    for (const s of series) rows.set(s.date, { date: s.date, value: s.value })
    for (const c of cumulativeContributions(txns, base, fx)) rows.set(c.date, { ...(rows.get(c.date) ?? { date: c.date }), contributed: c.net })
    return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date))
  }, [series, txns, base, fx])

  const tracked = useMemo(() => trackedReturn(series, txns, base, fx), [series, txns, base, fx])
  const acctRows = useMemo(() => list.flatMap(i => i.accounts.map(a => ({ id: a.id, name: `${a.name}${a.mask ? ` ••${a.mask}` : ''}`, inst: i.name, value: a.balance == null ? null : toBase(a.balance, a.currency, base, fx), currency: a.currency }))), [list, base, fx])
  const manual = useMemo(() => manualReturn(acctRows, netDeposits), [acctRows, netDeposits])
  const alloc = useMemo(() => allocation(pos, base, fx, by), [pos, base, fx, by])
  const sorted = useMemo(() => [...pos].map(p => ({ p, v: toBase(p.value, p.currency, base, fx) })).sort((a, b) => (b.v ?? -1) - (a.v ?? -1)), [pos, base, fx])
  const priceR = useMemo(() => priceRisk(
    pos.filter(p => !p.isCash && mkt.history[keyOf(p)]).map(p => ({ weight: toBase(p.value, p.currency, base, fx) ?? 0, points: mkt.history[keyOf(p)] })),
    mkt.bench,
  ), [pos, mkt.history, mkt.bench, base, fx])
  const priceRiskFull = useMemo(() => {
    if (!priceR) return null
    const invested = pos.filter(p => !p.isCash).reduce((a, p) => a + (toBase(p.value, p.currency, base, fx) ?? 0), 0)
    const covered = pos.filter(p => !p.isCash && mkt.history[keyOf(p)]).reduce((a, p) => a + (toBase(p.value, p.currency, base, fx) ?? 0), 0)
    return { ...priceR, coverage: invested ? covered / invested : 0 }
  }, [priceR, pos, mkt.history, base, fx])
  const risk = useMemo(() => assess(pos, base, fx, priceRiskFull), [pos, base, fx, priceRiskFull])

  const sentiments = useMemo(() => {
    const m = new Map<string, ReturnType<typeof summarizeSentiment>>()
    for (const p of pos) if (!p.isCash) m.set(keyOf(p), summarizeSentiment(mkt.news[keyOf(p)] ?? []))
    return m
  }, [pos, mkt.news])
  const portfolioSentiment = useMemo(() => {
    let w = 0, s = 0
    for (const p of pos) { const x = sentiments.get(keyOf(p)); const v = toBase(p.value, p.currency, base, fx); if (x && x.n && v) { w += v; s += v * x.score } }
    const score = w ? s / w : null
    return { score, label: score == null ? 'No news' : score >= 0.15 ? 'Positive' : score <= -0.15 ? 'Negative' : 'Mixed' }
  }, [pos, sentiments, base, fx])
  const feed = useMemo(() => {
    const rows = pos.filter(p => !p.isCash).flatMap(p => (mkt.news[keyOf(p)] ?? []).slice(0, 3).map(h => ({ ...h, tag: p.ticker ?? p.name })))
    const seen = new Set<string>()
    return rows.filter(r => !seen.has(r.url) && seen.add(r.url)).sort((a, b) => b.published.localeCompare(a.published)).slice(0, 12)
  }, [pos, mkt.news])

  const needsConsent = list.filter(i => i.status === 'consent_required')
  const asOf = Math.max(0, ...list.map(i => i.asOf ?? 0))
  const uniqueSecs = [...new Map(sorted.filter(x => !x.p.isCash && x.p.type !== 'derivative').map(x => [keyOf(x.p), x])).values()]

  const analyse = async () => {
    if (!apiKey) { setAi({ text: '', loading: false, error: 'Add your Gemini key in the chat panel first (Ask AI → key).' }); return }
    setAi({ text: '', loading: true, error: '' })
    const lines = sorted.filter(x => x.v != null).map(({ p, v }) => {
      const pl = plOf(p), sent = sentiments.get(keyOf(p)), mom = mkt.history[keyOf(p)] ? momentum(mkt.history[keyOf(p)], 30) : null
      return `${p.ticker ?? p.name} | ${p.name} | ${typeLabel(p.type)} | ${p.account} | ${sum.value ? Math.round((v! / sum.value) * 100) : 0}% | P/L ${pl?.pct != null ? pc(pl.pct) : 'n/a'} | news ${sent?.label ?? 'n/a'}${sent?.n ? ` (${sent.n} headlines, score ${sent.score.toFixed(2)})` : ''}${p.leveraged ? ' | LEVERAGED 2x/3x fund' : ''}${p.type === 'derivative' ? ' | OPTION contract' : ''}${mom != null ? ` | 1-month move ${pc(mom)}` : ''}`
    })
    const heads = uniqueSecs.slice(0, 6).map(({ p }) => `${p.ticker ?? p.name}: ${(mkt.news[keyOf(p)] ?? []).slice(0, 3).map(h => `"${h.title}"`).join('; ') || 'no recent headlines'}`)
    const prompt = [
      `Base currency ${base}. Date ${today}. Value ${Math.round(sum.value)}${sum.hasCost ? `, unrealised P/L ${Math.round(sum.pl)} (${pc(sum.plPct)})` : ', cost basis not reported'}, cash ${Math.round(sum.cash)}.`,
      `## Holdings (ticker | name | type | account | weight | P/L | news)\n${lines.join('\n')}`,
      `## Allocation by type\n${allocation(pos, base, fx, 'type').map(a => `${a.name} ${Math.round(a.pct * 100)}%`).join(', ')}\n## By currency\n${allocation(pos, base, fx, 'currency').map(a => `${a.name} ${Math.round(a.pct * 100)}%`).join(', ')}`,
      `## Risk score ${risk.level} (${risk.score})\n${risk.factors.map(f => `- ${f.label} [${f.level}]: ${f.detail}`).join('\n')}`,
      `## Investing pattern\nNet contributed ${Math.round(ret.netContributed)} since ${ret.since ?? 'n/a'}; contributed in ${dca.monthsWithContribution} of ${dca.months} months; current streak ${dca.streak}; ${ret.reliable && ret.xirr != null ? `annualised return ${pc(ret.xirr)}` : manual?.gainPct != null ? `gain on the user's entered net deposits: ${pc(manual.gainPct)} (not annualised)` : tracked?.ret != null ? `return since tracking began ${tracked.since}: ${pc(tracked.ret)}` : 'return not computed (history incomplete or too short)'}.`,
      `## Recent headlines\n${heads.join('\n')}`,
    ].join('\n\n')
    try { setAi({ text: await completeText(apiKey, SYSTEM, prompt), loading: false, error: '' }) }
    catch (e) { setAi({ text: '', loading: false, error: (e as Error).message }) }
  }

  /* ---------- states without data ---------- */
  if (inv.loading && !inv.data) return <div className="card c12 inv-empty"><RefreshCw size={20} className="spin" /> Loading your investments…</div>
  if (!list.length) {
    return (
      <div className="card inv-empty">
        <h2>Track your investments</h2>
        <p>Connect your brokerage (for example Wealthsimple) to see holdings, performance, risk, news and sentiment in one place.</p>
        <button className="btn primary" onClick={onOpenAccounts}><Link2 size={14} /> Connect a bank or card</button>
        {inv.error && <p className="acc-err">{inv.error}</p>}
      </div>
    )
  }

  const lowHistory = series.length < 3
  const shown = (label: string, v: string, sub?: string, tone?: 'up' | 'down') => (
    <div className="card kpi c3"><div className="label">{label}</div><div className={`val ${tone ?? ''}`}><CountUp value={v} /></div><div className="delta muted">{sub || ' '}</div></div>
  )

  return (
    <div className="grid inv">
      <div className={`card c12 inv-head${hasHoldings && sum.hasCost ? (sum.pl >= 0 ? ' in-black' : ' in-red') : ''}`}>
        <div>
          <div className="eyebrow">Investments · {list.map(i => i.name.replace(/ \(.*\)$/, '')).join(', ')}</div>
          <h1>{hasHoldings ? 'Your portfolio' : 'Your investment accounts'}</h1>
          <p className="muted">{list.reduce((a, i) => a + i.accounts.length, 0)} accounts{asOf ? ` · holdings as of ${ago(asOf)}` : ''}{hasHoldings ? ` · ${sum.positions} positions` : ''}</p>
          {hasHoldings && <div className="chips-row" style={{ marginTop: 10 }}><span className={`tag ${pricing.cls}`} title={priced.stats.rejected.length ? `Not used: ${priced.stats.rejected.map(r => `${r.ticker} (${r.reason.replace(/_/g, ' ')})`).join(', ')}` : undefined}>{pricing.text}</span></div>}
        </div>
        <button className="btn" onClick={() => { inv.reload(); quotes.refresh() }} disabled={inv.loading || quotes.busy}><RefreshCw size={14} className={inv.loading || quotes.busy ? 'spin' : ''} /> Refresh</button>
      </div>

      {needsConsent.map(i => (
        <div className="card c12 consent" key={i.id}>
          <div className="consent-ic"><KeyRound size={18} /></div>
          <div className="grow">
            <b>{i.name.replace(/ \(.*\)$/, '')} is connected, but SpendLens can't read your holdings yet</b>
            <p>You're seeing account balances only ({i.accounts.map(a => a.name).join(', ')}). To see positions, cost basis, returns and risk, give Plaid permission to read your investments. You'll sign in to {i.name.replace(/ \(.*\)$/, '')} once more.</p>
            <p className="muted tiny">Plaid treats Investments as a separate paid product, billed once it's used. Check your Plaid plan before granting access.</p>
          </div>
          <button className="btn primary" onClick={() => bank.openLink(i.id, undefined, { investments: true })} disabled={i.provider === 'demo'}><ShieldCheck size={14} /> Grant access</button>
        </div>
      ))}
      {list.filter(i => i.status === 'error').map(i => <div className="card c12 acc-note bad" key={i.id}>{i.name}: {i.error}</div>)}
      {missingFx.length > 0 && (
        <div className="card c12 acc-note">
          Some amounts are in {missingFx.join(', ')}, which isn't included in the totals yet.{' '}
          {missingFx.map(c => suggest[c]
            ? <button key={c} className="tag warn" onClick={() => onRate(c, suggest[c].rate)} title={`European Central Bank reference rate, ${suggest[c].date}`}>use today's rate: 1 {c} = {suggest[c].rate} {base}</button>
            : <button key={c} className="tag warn" onClick={() => onRate(c)}>set {c} → {base} rate</button>)}
        </div>
      )}

      {shown(hasHoldings ? (priced.stats.priced ? 'Portfolio value · market prices' : 'Portfolio value') : 'Account balances', $.full(valueNow),
        hasHoldings
          ? priced.stats.priced
            ? `${priced.stats.priced} of ${priced.stats.eligible} holdings at market prices · your broker reports ${$.full(brokerSum.value)} (${valueNow - brokerSum.value >= 0 ? '+' : '−'}${$.full(Math.abs(valueNow - brokerSum.value))})`
            : `${list.reduce((a, i) => a + i.accounts.length, 0)} accounts${residualTotal > 0 ? ` · matches your broker's balances, incl. ${$.full(residualTotal)} cash it doesn't itemise` : ''}`
          : `${list.reduce((a, i) => a + i.accounts.length, 0)} accounts · from balances`)}
      {hasHoldings && sum.hasCost
        ? shown('Gain / loss', `${sum.pl >= 0 ? '+' : '−'}${$.full(Math.abs(sum.pl))}`, `${pc(sum.plPct)} vs what you paid`, sum.pl >= 0 ? 'up' : 'down')
        : shown('Gain / loss', '–', hasHoldings ? 'Your broker did not report cost basis' : 'Needs holdings access')}
      {ret.reliable
        ? shown('Net contributed', $.full(ret.netContributed), `since ${ret.since} · gain ${ret.gain >= 0 ? '+' : '−'}${$.full(Math.abs(ret.gain))} (${pc(ret.gainPct)})`)
        : manual
          ? shown('Net contributed', $.full(manual.netDeposits), `the net deposits you entered, for ${manual.entered} of ${manual.accounts} accounts`)
          : shown('Net contributed', '–', 'Enter your net deposits below')}
      {ret.reliable
        ? ret.xirr != null
          ? shown('Your return', pc(ret.xirr), 'per year, money weighted (XIRR)', ret.xirr >= 0 ? 'up' : 'down')
          : shown('Your return', ret.gainPct != null ? pc(ret.gainPct) : '–', ret.days ? `over ${ret.days} days · too short to annualise` : 'Needs deposit history')
        : manual && manual.gainPct != null
          ? shown('Your return', pc(manual.gainPct), `on your entered deposits · gain ${manual.gain >= 0 ? '+' : '−'}${$.full(Math.abs(manual.gain))} · not annualised`, manual.gain >= 0 ? 'up' : 'down')
          : tracked && tracked.ret != null && tracked.days >= 7
            ? shown('Your return', pc(tracked.ret), `since ${tracked.since} (when tracking began) · ${tracked.days} days`, tracked.ret >= 0 ? 'up' : 'down')
            : shown('Your return', '–', tracked ? 'Tracking began recently: needs a week of history, or enter your net deposits below' : 'Tracking starts today: check back tomorrow, or enter your net deposits below')}

      {!ret.reliable && (
        <div className="card c12 fixret">
          <h3>Get your real return</h3>
          <div className="sub">Why it's blank, and two ways to fix it</div>
          <p className="muted">Your broker only shared {txns.length} investment transaction{txns.length === 1 ? '' : 's'}{ret.since ? ` (since ${ret.since})` : ''} through Plaid, so SpendLens can't tell how much you've put in over time. Without that, any return would be made up.</p>
          <div className="fix-grid">
            <div>
              <div className="qh">1 · Enter your net deposits (exact)</div>
              <p className="muted tiny">Open each account in your broker's app and look for <b>Net deposits</b> (total deposited minus withdrawn). Type it here in {base}. It stays on this device.</p>
              <div className="tablewrap"><table className="payees"><thead><tr><th>Account</th><th className="r">Value now</th><th className="r">Net deposits ({base})</th><th className="r">Gain</th></tr></thead>
                <tbody>{acctRows.map(r => {
                  const d = netDeposits[r.id], gain = r.value != null && Number.isFinite(d) ? r.value - d : null
                  return (
                    <tr key={r.id}>
                      <td><b>{r.name}</b><div className="muted tiny">{r.inst.replace(/ \(.*\)$/, '')}</div></td>
                      <td className="r num">{r.value == null ? '–' : $.full(r.value)}</td>
                      <td className="r"><input className="dep" type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" aria-label={`Net deposits for ${r.name}`}
                        defaultValue={Number.isFinite(d) ? d : ''} onChange={e => { const v = parseFloat(e.target.value); onNetDeposit(r.id, e.target.value === '' || !(v >= 0) ? null : v) }} /></td>
                      <td className={`r num ${gain == null ? '' : gain >= 0 ? 'up' : 'down'}`}>{gain == null ? '–' : `${gain >= 0 ? '+' : '−'}${$.full(Math.abs(gain))}`}</td>
                    </tr>
                  )
                })}</tbody></table></div>
            </div>
            <div>
              <div className="qh">2 · Automatic: return since tracking began</div>
              {tracked
                ? <p className="muted tiny">SpendLens has recorded your account values daily since <b>{tracked.since}</b> ({tracked.days} day{tracked.days === 1 ? '' : 's'}), and counts deposits seen since then separately from growth. {tracked.ret != null ? <>So far: <b className={tracked.ret >= 0 ? 'up' : 'down'}>{pc(tracked.ret)}</b>{tracked.days < 7 ? ' (too early to mean much)' : ''}.</> : ''}</p>
                : <p className="muted tiny">SpendLens started recording your account values today. From tomorrow it can show how your portfolio has changed since, correctly ignoring any money you add or take out. This needs no input from you.</p>}
              <p className="muted tiny">The daily sync (<code>npm run sync:install</code>) keeps this building even when the app is closed.</p>
            </div>
          </div>
        </div>
      )}

      <div className="card c8">
        <h3>Growth</h3>
        <div className="sub">Portfolio value vs money you put in{lowHistory ? ` · value history starts today and builds daily (${series.length} day${series.length === 1 ? '' : 's'} so far)` : ''}</div>
        <ResponsiveContainer width="100%" height={280}>
          <ComposedChart data={growth}>
            <CartesianGrid stroke="var(--line)" vertical={false} />
            <XAxis dataKey="date" tickFormatter={d => d.slice(2, 7)} minTickGap={36} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} />
            <YAxis tickFormatter={$.compact} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} width={60} />
            <Tooltip content={<Tip fmt={$.full} />} />
            <Area dataKey="value" name="Value" type="monotone" stroke="var(--accent)" strokeWidth={2.5} fill="var(--accent)" fillOpacity={0.12} connectNulls dot={lowHistory ? { r: 4 } : false} />
            <Line dataKey="contributed" name="Contributed" type="stepAfter" stroke="var(--chart-line)" strokeWidth={2} strokeDasharray="5 4" dot={false} connectNulls />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="card c4">
        <h3>Allocation</h3>
        <div className="seg">{(['holding', 'type', 'account', 'currency'] as AllocBy[]).map(k => <button key={k} className={by === k ? 'on' : ''} onClick={() => setBy(k)}>{k}</button>)}</div>
        {alloc.length ? (
          <>
            <ResponsiveContainer width="100%" height={170}>
              <PieChart><Pie data={alloc} dataKey="value" innerRadius={50} outerRadius={78} paddingAngle={2} stroke="none">
                {alloc.map((a, i) => <Cell key={a.name} fill={PALETTE[i % PALETTE.length]} />)}
              </Pie><Tooltip content={<Tip fmt={$.full} />} /></PieChart>
            </ResponsiveContainer>
            <div className="legend">{alloc.slice(0, 7).map((a, i) => (
              <div className="row" key={a.name}><span className="grow lg" style={{ '--c': PALETTE[i % PALETTE.length] } as CSSProperties}>{a.name}</span><span className="num">{$.full(a.value)}</span><span className="muted num" style={{ width: 38, textAlign: 'right' }}>{Math.round(a.pct * 100)}%</span></div>
            ))}</div>
          </>
        ) : <div className="muted" style={{ padding: '30px 0' }}>Allocation appears once holdings are available.</div>}
      </div>

      {hasHoldings && (
        <div className="card c12">
          <h3>Holdings</h3>
          <div className="sub">Positions across all accounts · prices as last reported by your broker</div>
          <div className="tablewrap"><table className="hold">
            <thead><tr><th>Holding</th><th>Account</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Day</th><th className="r">Value</th><th>Weight</th><th className="r">P/L</th><th>News</th></tr></thead>
            <tbody>{sorted.map(({ p, v }) => {
              const pl = plOf(p), s = sentiments.get(keyOf(p)), w = v && sum.value ? v / sum.value : 0
              return (
                <tr key={p.key}>
                  <td>{p.residual ? <b>Cash (not itemised by your broker)</b> : <><b>{p.isCash ? 'Cash' : p.ticker ?? p.name}</b>{!p.isCash && p.ticker && <span className="muted"> · {p.name}</span>}</>}<span className="tag mini">{typeLabel(p.type)}</span>{p.leveraged && <span className="tag mini bad" title="2x/3x leveraged fund">leveraged</span>}</td>
                  <td className="muted">{p.account}</td>
                  <td className="r num">{p.isCash ? '' : fig(p.qty.toLocaleString('en-CA', { maximumFractionDigits: 4 }))}</td>
                  <td className="r num">{p.isCash ? '' : <>{px(p.price, p.currency)}{p.live && <span className={`tag mini ${p.live.isLive ? 'ok' : ''}`} title={`${p.live.source} · ${new Date(p.live.asOf).toLocaleString()}`}>{p.live.isLive ? 'live' : 'close'}</span>}</>}</td>
                  <td className={`r num ${p.live?.changePct == null ? '' : p.live.changePct >= 0 ? 'up' : 'down'}`}>{p.live?.changePct == null ? '' : pc(p.live.changePct / 100)}</td>
                  <td className="r num">{v == null ? px(p.value, p.currency) : $.full(v)}{p.currency !== base && <span className="tag mini">{p.currency}</span>}</td>
                  <td>{v == null ? <span className="muted tiny">needs {p.currency} rate</span> : <div className="wbar"><i style={{ width: `${Math.min(100, w * 100)}%` }} /><span>{(w * 100).toFixed(1)}%</span></div>}</td>
                  <td className={`r num ${pl ? (pl.pl >= 0 ? 'up' : 'down') : ''}`}>{pl ? <>{pl.pl >= 0 ? '+' : '−'}{px(Math.abs(pl.pl), p.currency)}<div className="tiny">{pc(pl.pct)}</div></> : '–'}</td>
                  <td>{p.isCash ? '' : s?.n ? <span className={`tag ${sentCls(s.label)}`}>{s.label}</span> : <span className="muted tiny">{mkt.loading ? '…' : 'none'}</span>}</td>
                </tr>
              )
            })}</tbody>
          </table></div>
        </div>
      )}

      <div className="card c6">
        <h3>How you invest</h3>
        <div className="sub">Monthly deposits, purchases and income</div>
        {flows.length ? (
          <ResponsiveContainer width="100%" height={210}>
            <BarChart data={flows.slice(-18)}>
              <CartesianGrid stroke="var(--line)" vertical={false} />
              <XAxis dataKey="month" tickFormatter={m => fmtMonth(m)} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} />
              <YAxis tickFormatter={$.compact} stroke="var(--subtle)" tickLine={false} axisLine={false} fontSize={11} width={52} />
              <Tooltip content={<Tip fmt={$.full} />} />
              <Bar dataKey="contributions" name="Deposited" fill="var(--good)" radius={[4, 4, 0, 0]} maxBarSize={18} />
              <Bar dataKey="buys" name="Invested in securities" fill="var(--accent)" radius={[4, 4, 0, 0]} maxBarSize={18} />
              <Bar dataKey="income" name="Dividends & interest" fill="var(--info)" radius={[4, 4, 0, 0]} maxBarSize={18} />
            </BarChart>
          </ResponsiveContainer>
        ) : <div className="muted" style={{ padding: '30px 0' }}>{txns.length ? `${txns.length} investment transaction${txns.length === 1 ? ' is' : 's are'} in ${[...new Set(txns.map(t => t.currency).filter(c => c && c !== base))].join(', ')} and can't be shown until an exchange rate is set (see the yellow banner above).` : 'No investment transactions in the history yet.'}</div>}
        <ul className="notes">
          {dca.months > 0 && dca.monthsWithContribution > 0 && <li>You deposited in <b>{dca.monthsWithContribution} of {dca.months}</b> months ({Math.round(dca.consistency * 100)}%){dca.streak > 1 ? `, a ${dca.streak}-month streak` : ''}. {dca.consistency >= 0.8 ? 'That is a steady habit.' : dca.consistency >= 0.5 ? 'Fairly regular, with gaps.' : 'Quite irregular: automatic deposits would smooth it.'}</li>}
          {dca.avgContribution != null && <li>A typical deposit is <b>{$.full(dca.avgContribution)}</b>{dca.avgBuyGapDays != null ? `, and you buy about every ${Math.round(dca.avgBuyGapDays)} days` : ''}.</li>}
          {flows.reduce((a, f) => a + f.income, 0) > 0 && <li>Dividends and interest received: <b>{$.full(flows.reduce((a, f) => a + f.income, 0))}</b> in this history.</li>}
          {ret.since && <li className="muted">History starts {ret.since}; earlier deposits aren't included{ret.reliable ? ', so returns only reflect this period' : ', and the account is worth much more than the deposits visible, so no return is shown'}.</li>}
        </ul>
      </div>

      <div className="card c6">
        <h3>Risk</h3>
        <div className="sub">Where your portfolio is exposed, and why</div>
        {risk.level === 'Unknown' ? <div className="muted" style={{ padding: '30px 0' }}>Risk analysis needs holdings access.</div> : (
          <>
            <div className="risk-head"><span className={`risk-badge ${risk.level.toLowerCase()}`}>{risk.level} risk</span><span className="muted tiny">score {risk.score} · every point is explained below</span></div>
            <ul className="factors">{risk.factors.map(f => (
              <li key={f.label}><i className={`dot-${f.level}`} /><div><b>{f.label}</b><div className="muted">{f.detail}</div></div></li>
            ))}</ul>
            {priceRiskFull ? (
              <div className="pr-tiles">
                <div><span>Volatility</span><b>{priceRiskFull.vol != null ? `${Math.round(priceRiskFull.vol * 100)}%` : '–'}</b></div>
                <div><span>Worst drop</span><b>{priceRiskFull.maxDrawdown != null ? `−${Math.round(-priceRiskFull.maxDrawdown * 100)}%` : '–'}</b></div>
                <div><span>Beta</span><b>{priceRiskFull.beta != null ? priceRiskFull.beta.toFixed(2) : '–'}</b></div>
                <div className="muted tiny">from the last ~100 trading days of prices; covers {Math.round(priceRiskFull.coverage * 100)}% of your invested money{mkt.historyReason === 'rate_limited' ? ' · more loading (free plan allows 5 requests a minute)' : ''}</div>
                {Object.keys(mkt.splits).length > 0 && <div className="muted tiny">Adjusted for apparent stock splits: {Object.entries(mkt.splits).map(([k, v]) => `${k} (${v.map(x => `${x.date.slice(5)}, ${x.factor >= 1 ? `${x.factor}-for-1` : `1-for-${Math.round(1 / x.factor)}`}`).join('; ')})`).join(', ')}. Without this, a split looks like a crash.</div>}
              </div>
            ) : (
              <div className="acc-note" style={{ marginTop: 12 }}><Info size={13} /> Volatility, beta and worst-drop need price history. {inv.data?.historyAvailable ? (mkt.historyReason === 'rate_limited' ? 'The free plan allows 5 requests a minute; waiting for the next window…' : mkt.loading ? 'Loading…' : 'Price history is not available for these holdings.') : <>Add a free Alpha Vantage key as <code>ALPHAVANTAGE_KEY</code> in <code>.env.local</code> and restart to enable them.</>}</div>
            )}
          </>
        )}
      </div>

      <div className="card c12">
        <h3>Market sentiment & news</h3>
        <div className="sub">Recent headlines about what you own, scored by a simple word list (a rough signal, not a forecast)</div>
        {uniqueSecs.length === 0 ? <div className="muted">News appears once holdings are available.</div> : (
          <div className="news-grid">
            <div>
              <div className="sent-head">
                <span className={`tag ${sentCls(portfolioSentiment.label)}`}>{portfolioSentiment.label}</span>
                <span className="muted tiny">portfolio-weighted tone of recent news{mkt.loading ? ' · loading…' : ''}</span>
              </div>
              {uniqueSecs.map(({ p }) => {
                const s = sentiments.get(keyOf(p)), mom = mkt.history[keyOf(p)] ? momentum(mkt.history[keyOf(p)], 30) : null
                const score = s?.n ? s.score : 0
                return (
                  <div className="sent-row" key={p.key}>
                    <span className="sent-name">{p.ticker ?? p.name}</span>
                    <div className="sent-bar"><i style={{ left: '50%', width: `${Math.abs(score) * 50}%`, transform: score < 0 ? 'translateX(-100%)' : 'none', background: score < 0 ? 'var(--bad)' : 'var(--good)' }} /></div>
                    <span className="muted tiny sent-n">{s?.n ? `${s.positive}↑ ${s.negative}↓ of ${s.n}` : 'no news'}</span>
                    {mom != null && <span className={`tiny ${mom >= 0 ? 'up' : 'down'}`}>{pc(mom)} 1M</span>}
                  </div>
                )
              })}
            </div>
            <div className="feed">
              <div className="qh"><Newspaper size={12} /> Latest headlines</div>
              {feed.length ? feed.map(h => (
                <a className="feed-item" key={h.url} href={h.url} target="_blank" rel="noreferrer">
                  <span className="tag mini">{h.tag}</span>
                  <span className="grow">{h.title}</span>
                  <span className="muted tiny">{h.source} · {ago(Date.parse(h.published))}</span><ExternalLink size={11} />
                </a>
              )) : <div className="muted">{mkt.loading ? 'Loading headlines…' : 'No recent headlines found.'}</div>}
            </div>
          </div>
        )}
      </div>

      <div className="card c12">
        <div className="ai-head"><div><h3>AI read of your portfolio</h3><div className="sub">Gemini reasons over your holdings, risk, pattern and headlines. Education, not advice</div></div>
          <button className="btn primary" onClick={analyse} disabled={ai.loading || !hasHoldings}>{ai.loading ? <RefreshCw size={14} className="spin" /> : <Sparkles size={14} />} {ai.text ? 'Analyse again' : 'Analyse my portfolio'}</button></div>
        {!hasHoldings && <div className="muted">Available once holdings are connected.</div>}
        {ai.error && <div className="acc-err">{ai.error} {!apiKey && <button className="tag" onClick={onOpenChat}>Open Ask AI</button>}</div>}
        {ai.text && <div className="md ai-out"><ReactMarkdown remarkPlugins={[remarkGfm]}>{maskText(ai.text)}</ReactMarkdown></div>}
      </div>

      <div className="card c12 disclaimer"><AlertTriangle size={14} /> SpendLens shows information about your own accounts, not investment advice. Risk scores and sentiment are simple, transparent estimates; past performance does not predict future results. Cost basis and history depend on what your broker reports.</div>
    </div>
  )
}
