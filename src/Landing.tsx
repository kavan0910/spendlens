import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { ArrowsLeftRight, ChartLineUp, ChatCircleDots, ClockClockwise, ShieldCheck } from '@phosphor-icons/react'
import { Footer } from './Pages'
import Reconcile from './Reconcile'

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Scroll reveal: rises 32px and fades in once, using IntersectionObserver (never a scroll listener). */
function Reveal({ children, className = '' }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (reduced() || !('IntersectionObserver' in window)) { el.classList.add('in'); return }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { el.classList.add('in'); io.disconnect() } }, { threshold: 0.15 })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return <div ref={ref} className={`reveal ${className}`}>{children}</div>
}

/** Words start muted and light up one at a time, in reading order, as they cross a trigger line. */
function WordReveal({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    const words = [...(ref.current?.querySelectorAll<HTMLElement>('.w') ?? [])]
    if (reduced() || !('IntersectionObserver' in window)) { words.forEach(w => w.classList.add('lit')); return }
    const io = new IntersectionObserver(entries => { for (const e of entries) if (e.isIntersecting) { e.target.classList.add('lit'); io.unobserve(e.target) } }, { rootMargin: '0px 0px -35% 0px' })
    words.forEach(w => io.observe(w))
    return () => io.disconnect()
  }, [])
  return <p ref={ref}>{text.split(' ').map((w, i) => <span key={i} className="w">{w}{' '}</span>)}</p>
}

const BENEFITS = [
  { icon: <ShieldCheck size={20} />, title: 'Totals you can check', text: 'Every statement row is matched against your running balance, so a wrong total shows up before you rely on it.' },
  { icon: <ArrowsLeftRight size={20} />, title: 'Nothing counted twice', text: 'Card payments and moves between your own accounts are left out. Refunds reduce spending instead of inflating income.', wide: true },
  { icon: <ChartLineUp size={20} />, title: 'Investments with the risks spelled out', text: 'Holdings, returns, concentration and leveraged funds in one view, with news and a plain explanation of every risk point.', wide: true },
  { icon: <ChatCircleDots size={20} />, title: 'Ask, then approve', text: 'Ask a question about your money, or ask to recategorize a merchant. You see exactly what would change before anything does.' },
  { icon: <ClockClockwise size={20} />, title: 'Updates on its own', text: 'A daily sync pulls new transactions and records your portfolio value, even when the app is closed.', full: true },
]

const FAQ: [string, string][] = [
  ['Is my financial data private?', 'Your data stays on the computer that runs SpendLens. Bank connections are stored encrypted on that machine. When you use the AI chat or the portfolio read, the transactions involved are sent to Google Gemini for that request. Price and news lookups send only ticker symbols.'],
  ['Does SpendLens see my bank password?', 'No. You sign in inside Plaid\'s own window. SpendLens receives an access token that can read transactions and balances, nothing else.'],
  ['Can it move money or make trades?', 'No. Every connection is read only.'],
  ['Which banks, cards and brokerages work?', 'Any institution that Plaid supports in your country. Search for yours in the connect window. Coverage varies by issuer and by country, so check before you plan around a specific card.'],
  ['What does it cost?', 'SpendLens has no price in this build. Plaid may charge for live bank connections and for access to investment accounts, so check your Plaid plan. The Finnhub, Alpha Vantage and Gemini keys are optional and have free plans with daily limits.'],
  ['How do I remove my data?', 'Use the delete button on the dashboard to clear transactions from the browser. Use Disconnect in Accounts to remove a connection and its stored data from the encrypted file on your computer.'],
  ['Is this investment advice?', 'No. SpendLens shows information about your own accounts. Risk scores and headline sentiment are simple, transparent estimates, and past performance does not predict future results.'],
  ['Does it work on a phone?', 'The interface adapts to small screens, but SpendLens runs on your computer, so you open it from there.'],
]

export default function Landing({ onConnect, canConnect, onSample, onFiles, fileRef, loading }: {
  onConnect: () => void; canConnect: boolean; onSample: () => void; onFiles: (f: FileList) => void; fileRef: RefObject<HTMLInputElement | null>; loading: boolean
}) {
  const primary = canConnect ? { label: 'Connect your accounts', run: onConnect } : { label: 'Try it with sample data', run: onSample }
  const Cta = () => (
    <div className="lp-cta">
      <button className="btn primary big-btn" onClick={primary.run} disabled={loading}>{loading ? 'Reading your statement' : primary.label}</button>
      {canConnect && <button className="lp-link" onClick={onSample}>or explore with sample data</button>}
      <button className="lp-link" onClick={() => fileRef.current?.click()}>Upload a statement file</button>
      <input ref={fileRef} type="file" hidden multiple accept=".csv,.xlsx,.xls,.pdf" onChange={e => e.target.files && onFiles(e.target.files)} />
    </div>
  )

  return (
    <main id="main" className="lp">
      <Reconcile cta={<Cta />} />

      <section className="tagline" aria-label="What SpendLens does">
        <WordReveal text="Know what you earned, what you spent and what you kept. Every number checked against your balance, nothing counted twice." />
      </section>

      <section id="problem">
        <Reveal>
          <div className="lp-head"><span className="lp-label">(the problem)</span><h2>Your money lives in five apps. The full picture lives in none.</h2><p>Bank, card and brokerage apps each show their own slice. Adding them up by hand means copied exports, double counted card payments and a savings rate nobody trusts.</p></div>
          <div className="lp-split">
            <div className="lp-card"><h3>Without SpendLens</h3><p>Three exports, one spreadsheet, and a card payment that shows up as both income and spending. By the time the numbers add up, the month is over.</p></div>
            <div className="lp-card"><h3>With SpendLens</h3><p>Connect once. Transfers between your own accounts are recognised, refunds are netted, and every total says where it came from.</p></div>
          </div>
        </Reveal>
      </section>

      <section id="features">
        <Reveal>
          <div className="lp-head"><span className="lp-label">(what it does)</span><h2>Built around numbers you can defend</h2><p>Five things that decide whether a money dashboard is worth opening.</p></div>
          <div className="lp-grid">
            {BENEFITS.map(b => (
              <div key={b.title} className={`lp-card${b.wide ? ' wide' : ''}${b.full ? ' full' : ''}`}><div className="ic">{b.icon}</div><h3>{b.title}</h3><p>{b.text}</p></div>
            ))}
          </div>
        </Reveal>
      </section>

      <section id="how">
        <Reveal>
          <div className="lp-head"><span className="lp-label">(how it works)</span><h2>From sign in to clear picture in three steps</h2></div>
          <div className="lp-grid">
            <div className="lp-card lp-step"><span className="n">01</span><h3>Connect your accounts</h3><p>Sign in at your bank, card issuer or brokerage inside Plaid&apos;s window. SpendLens never sees your password.</p></div>
            <div className="lp-card lp-step"><span className="n">02</span><h3>Review what it found</h3><p>Tell it which transfers are your own accounts and which are spending, and set an exchange rate if you hold more than one currency.</p></div>
            <div className="lp-card lp-step"><span className="n">03</span><h3>Ask, track and compare</h3><p>Watch spending, savings and investments update daily, and ask the assistant about anything that looks off.</p></div>
          </div>
        </Reveal>
      </section>

      <section id="proof">
        <Reveal>
          <div className="lp-head"><span className="lp-label">(proof you can check)</span><h2>Built to be checked, not just trusted</h2><p>No customer logos or quotes here. These are things you can verify yourself in the app.</p></div>
          <div className="lp-grid">
            <div className="lp-card"><h3>Balance reconciliation</h3><p>Imported statements show how many rows match the balance column, and which rows could not be read.</p></div>
            <div className="lp-card"><h3>Every price has a label</h3><p>Prices are marked live, last close or from your broker, and a quote far from the broker&apos;s price is rejected instead of used.</p></div>
            <div className="lp-card"><h3>Explained risk</h3><p>The risk score lists each point it adds and why, including leveraged funds, options and concentration.</p></div>
          </div>
        </Reveal>
      </section>

      <section id="faq">
        <Reveal>
          <div className="lp-head"><span className="lp-label">(questions)</span><h2>Questions people ask first</h2></div>
          <div className="faq">{FAQ.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}</div>
        </Reveal>
      </section>

      <section className="lp-final" aria-labelledby="final-title">
        <Reveal>
          <div className="box">
            <h2 id="final-title" className="hero-text">See the whole picture today</h2>
            <p>Read only access, stored on your computer, and removable with one click. Nothing is charged by SpendLens.</p>
            <Cta />
          </div>
        </Reveal>
      </section>

      <Footer />
    </main>
  )
}
