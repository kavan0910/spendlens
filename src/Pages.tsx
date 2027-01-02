import { ArrowLeft } from '@phosphor-icons/react'

const home = () => { location.hash = '#/' ; scrollTo(0, 0) }

export function Footer() {
  return (
    <footer className="footer noprint">
      <span>SpendLens. Information about your own accounts, not financial advice.</span>
      <nav aria-label="Legal"><a href="#/privacy">Privacy</a><a href="#/terms">Terms</a></nav>
    </footer>
  )
}

export function LegalPage({ kind }: { kind: 'privacy' | 'terms' }) {
  return (
    <main id="main" className="page">
      {kind === 'privacy' ? (
        <>
          <h1 className="hero-text">Privacy</h1>
          <p>SpendLens is built to keep your financial data on your own computer. This page describes where it goes.</p>
          <h2>What stays on your computer</h2>
          <ul>
            <li>Transactions you import and your category choices are stored in your browser.</li>
            <li>Connections to banks, cards and brokerages, with their transactions, balances and holdings, are stored in an encrypted file next to the app.</li>
            <li>Your API keys are stored in a local settings file or in your browser.</li>
          </ul>
          <h2>What leaves your computer, and only when you use it</h2>
          <ul>
            <li>Plaid receives your sign in when you connect an account, and supplies the data SpendLens reads. SpendLens never sees your bank password.</li>
            <li>Google Gemini receives the transactions or holdings involved when you use the AI chat or the portfolio read, and a bill photo when you scan it.</li>
            <li>If you email a friend a payment request from Split, the message, the receipts you tick and their address go through the mail server you configured.</li>
            <li>Finnhub, Alpha Vantage and Google News receive ticker symbols and company names to return prices and headlines.</li>
            <li>Yahoo Finance, TradingView and TipRanks receive the ticker symbols on your Markets watchlist, to return prices, charts, analyst forecasts and rankings.</li>
            <li>If you turn on signal emails, the alert text (ticker, direction, price) goes through the mail server you configure, Gmail by default.</li>
            <li>The European Central Bank reference rate service receives a currency pair to return an exchange rate.</li>
          </ul>
          <h2>Removing your data</h2>
          <p>Delete transactions from the browser with the delete button on the dashboard. Remove a connection and its stored data with Disconnect in Accounts.</p>
        </>
      ) : (
        <>
          <h1 className="hero-text">Terms</h1>
          <p>SpendLens is software for looking at your own money. By using it you agree to the following.</p>
          <h2>No financial advice</h2>
          <p>SpendLens shows information about your accounts. Risk scores, sentiment scores and AI summaries are simple estimates and are not advice. Past performance does not predict future results.</p>
          <h2>Accuracy</h2>
          <p>Figures depend on what your institutions report, and on rules described in the app. Check anything important against your own statements.</p>
          <h2>Third party services</h2>
          <p>Connections, prices, news and AI features use services run by others, and their own terms and fees apply. Some, such as Plaid, may charge for access.</p>
          <h2>No warranty</h2>
          <p>The software is provided as is, without warranty of any kind. You are responsible for your keys and for the computer it runs on.</p>
        </>
      )}
      <button className="btn" onClick={home}><ArrowLeft size={16} /> Back to SpendLens</button>
    </main>
  )
}

export function NotFound() {
  return (
    <main id="main" className="notfound">
      <h1 className="hero-text" style={{ margin: '0 auto' }}>Page not found</h1>
      <p>That address does not match anything in SpendLens.</p>
      <button className="btn primary" onClick={home}><ArrowLeft size={16} /> Back to SpendLens</button>
    </main>
  )
}
