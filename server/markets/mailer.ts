/**
 * SMTP delivery for signal alerts (nodemailer). Configure in .env.local:
 *   SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, ALERT_EMAIL_TO (comma/semicolon list), ALERT_EMAIL_FROM
 * Each timeframe has its own template so a 1-hour alert is unmistakable next to a daily one.
 */
import nodemailer, { type Transporter } from 'nodemailer'
import { includeTimeframe } from './timeframes.ts'

export interface SignalAlert {
  symbol: string; yahooSymbol: string; price: number; currency: string; signalTime: number
  signalType?: 'buy' | 'sell'; source?: 'watchlist' | 'forecast'; timeframe?: string
}

// Per-type presentation for the alert email (buy vs sell).
const SIGNAL_PRESETS = {
  buy: {
    emoji: '🟢',
    label: 'Buy',
    accent: '#059669',
    accentSoft: '#ecfdf5',
    accentDark: '#34d399',
    arrow: '▲',
    crossing: 'MA13 crossed above MA21',
  },
  sell: {
    emoji: '🔴',
    label: 'Sell',
    accent: '#e11d48',
    accentSoft: '#fff1f2',
    accentDark: '#fb7185',
    arrow: '▼',
    crossing: 'MA13 crossed below MA21',
  },
}

// Which list the symbol came from. Drives the ribbon + the "why" line inside
// whichever timeframe template renders it.
const SOURCE_PRESETS = {
  watchlist: {
    label: 'Watchlist',
    subjectTag: 'Watchlist',
    emoji: '⭐',
    eyebrow: 'Watchlist signal · you\'re tracking this',
    ribbon: '#f59e0b',
    ribbonText: '#ffffff',
    why: (symbol: string) =>
      `<strong>${symbol}</strong> is on <strong>your watchlist</strong>.`,
  },
  forecast: {
    label: 'Top Analyst Forecast',
    subjectTag: 'Top Analyst Pick',
    emoji: '🏆',
    eyebrow: 'Top analyst forecast · from today\'s list',
    ribbon: '#6366f1',
    ribbonText: '#ffffff',
    why: (symbol: string) =>
      `<strong>${symbol}</strong> is on today's <strong>top analyst-rated forecast list</strong>.`,
  },
}

// Timeframe identity. `subjectTag` is spelled out in the mail title so the
// timeframe is unmistakable at a glance in the inbox list.
const TIMEFRAME_PRESETS = {
  '1d': {
    id: '1d',
    label: 'Daily',
    chartLabel: 'daily',
    subjectTag: 'Daily',
    note: 'Daily bars — a slower, higher-conviction crossover.',
  },
  '1h': {
    id: '1h',
    label: '1-Hour',
    chartLabel: '1-hour',
    subjectTag: '1-Hour',
    note: 'Hourly bars — faster and noisier than the daily signal. Confirmed on a closed bar.',
  },
}

const emailFooter = `
      <tr>
        <td style="padding:16px 28px;background:#f8fafc;border-top:1px solid #eef1f6">
          <p style="margin:0;color:#94a3b8;font-size:12px;line-height:1.5">
            Sent by <strong style="color:#64748b">SpendLens</strong> · MA Emperor signal scanner.
            This is an automated alert, not investment advice.
          </p>
        </td>
      </tr>`

// ─────────────────────────────────────────────────────────────────────────────
// TEMPLATE — DAILY (1d)
// Light, roomy, editorial. Reads as a considered, higher-conviction call: big
// signal-coloured header band, generous spacing, a full detail table.
// ─────────────────────────────────────────────────────────────────────────────
const dailyRow = (labelText: string, valueHtml: string) => `
        <tr>
          <td style="padding:10px 0;border-top:1px solid #eef1f6;color:#64748b;font-size:13px">${labelText}</td>
          <td style="padding:10px 0;border-top:1px solid #eef1f6;color:#0f172a;font-size:14px;font-weight:600;text-align:right">${valueHtml}</td>
        </tr>`

function renderDaily({ symbol, signal, source, priceText, currency, when, tvUrl }: any) {
  return `
  <div style="background:#f1f5f9;padding:24px 12px;font-family:-apple-system,Segoe UI,Roboto,Arial,Helvetica,sans-serif">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 6px 24px rgba(15,23,42,0.08)">
      <tr>
        <td style="background:${source.ribbon};padding:8px 28px;color:${source.ribbonText};font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase">
          ${source.emoji} ${source.eyebrow}
        </td>
      </tr>
      <tr>
        <td style="background:${signal.accent};padding:22px 28px">
          <div style="color:#ffffff;font-size:12px;letter-spacing:0.14em;text-transform:uppercase;opacity:0.85">
            📅 Daily timeframe · MA Emperor
          </div>
          <div style="color:#ffffff;font-size:26px;font-weight:700;margin-top:6px">${signal.arrow} ${signal.label} ${symbol}</div>
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px">
          <div style="margin-bottom:16px">
            <span style="display:inline-block;background:${signal.accentSoft};color:${signal.accent};font-size:12px;font-weight:700;padding:5px 12px;border-radius:999px;margin-right:6px">${signal.emoji} ${signal.label} signal</span>
            <span style="display:inline-block;background:#e0f2fe;color:#0369a1;font-size:12px;font-weight:700;padding:5px 12px;border-radius:999px;margin-right:6px">📅 Daily</span>
            <span style="display:inline-block;background:#fffbeb;color:#b45309;font-size:12px;font-weight:700;padding:5px 12px;border-radius:999px">${source.emoji} ${source.label}</span>
          </div>
          <p style="margin:0 0 18px;color:#475569;font-size:14px;line-height:1.55">
            ${source.why(symbol)} It printed a fresh
            <strong style="color:${signal.accent}">${signal.label.toLowerCase()}</strong> crossover —
            <strong>${signal.crossing}</strong> on the <strong>daily</strong> chart.
          </p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            ${dailyRow('Signal', `<span style="color:${signal.accent}">${signal.label.toUpperCase()}</span>`)}
            ${dailyRow('Timeframe', '📅 Daily')}
            ${dailyRow('Price at signal', `${priceText} ${currency}`)}
            ${dailyRow('List', source.label)}
            ${dailyRow('Signal bar (UTC)', when)}
          </table>
          <div style="margin-top:24px;text-align:center">
            <a href="${tvUrl}" style="display:inline-block;background:${signal.accent};color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 28px;border-radius:10px">Open ${symbol} daily chart →</a>
          </div>
        </td>
      </tr>
      ${emailFooter}
    </table>
  </div>`
}

// ─────────────────────────────────────────────────────────────────────────────
// TEMPLATE — 1-HOUR (1h)
// Dark "intraday terminal": violet rail, monospace price/timestamps, compact rows,
// and an explicit speed/noise caveat. Structurally different from the daily
// template on purpose — you should never mistake one for the other.
// ─────────────────────────────────────────────────────────────────────────────
const hourlyRow = (labelText: string, valueHtml: string) => `
        <tr>
          <td style="padding:9px 0;border-top:1px solid #1e293b;color:#64748b;font-size:12px;letter-spacing:0.04em;text-transform:uppercase">${labelText}</td>
          <td style="padding:9px 0;border-top:1px solid #1e293b;color:#e2e8f0;font-size:14px;font-weight:600;text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">${valueHtml}</td>
        </tr>`

function renderHourly({ symbol, signal, source, priceText, currency, when, tvUrl }: any) {
  return `
  <div style="background:#020617;padding:24px 12px;font-family:-apple-system,Segoe UI,Roboto,Arial,Helvetica,sans-serif">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;margin:0 auto;background:#0b1220;border:1px solid #1e293b;border-radius:14px;overflow:hidden;box-shadow:0 10px 30px rgba(2,6,23,0.6)">
      <tr>
        <td style="background:linear-gradient(90deg,#7c3aed,#a855f7);padding:9px 24px;color:#ffffff;font-size:11px;font-weight:800;letter-spacing:0.18em;text-transform:uppercase;text-align:center">
          ⚡ 1-Hour intraday signal
        </td>
      </tr>
      <tr>
        <td style="padding:22px 24px 14px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="border-left:3px solid #a855f7;padding-left:12px">
                <div style="color:#a855f7;font-size:11px;font-weight:700;letter-spacing:0.16em;text-transform:uppercase">⏱ 1-Hour bar · MA Emperor</div>
                <div style="color:#f8fafc;font-size:30px;font-weight:800;letter-spacing:0.02em;margin-top:4px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">${symbol}</div>
              </td>
              <td style="text-align:right;vertical-align:middle">
                <span style="display:inline-block;background:${signal.accent};color:#ffffff;font-size:13px;font-weight:800;padding:7px 16px;border-radius:6px;letter-spacing:0.08em">${signal.arrow} ${signal.label.toUpperCase()}</span>
                <div style="color:${signal.accentDark};font-size:20px;font-weight:700;margin-top:8px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">${priceText}</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:0 24px">
          <div style="background:#1e1b4b;border:1px solid #4c1d95;border-radius:10px;padding:12px 14px;color:#c4b5fd;font-size:12.5px;line-height:1.5">
            ${source.emoji} ${source.why(symbol)} ${signal.crossing} on the <strong>1-hour</strong> chart.
          </div>
        </td>
      </tr>
      <tr>
        <td style="padding:14px 24px 0">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            ${hourlyRow('Signal', `<span style="color:${signal.accentDark}">${signal.label.toUpperCase()}</span>`)}
            ${hourlyRow('Timeframe', '⏱ 1-HOUR')}
            ${hourlyRow('Price', `${priceText} ${currency}`)}
            ${hourlyRow('List', source.label)}
            ${hourlyRow('Bar close (UTC)', when)}
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:16px 24px 4px">
          <div style="background:#0f172a;border-left:3px solid #f59e0b;border-radius:6px;padding:10px 12px;color:#94a3b8;font-size:11.5px;line-height:1.5">
            <strong style="color:#fbbf24">⚠ Fast timeframe.</strong> Hourly signals fire far more often than daily ones and carry more noise.
            This cross is confirmed on a <strong style="color:#e2e8f0">closed</strong> 1-hour bar.
          </div>
          <div style="margin:20px 0 8px;text-align:center">
            <a href="${tvUrl}" style="display:inline-block;background:#a855f7;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:12px 28px;border-radius:8px">Open ${symbol} 1-hour chart →</a>
          </div>
        </td>
      </tr>
      <tr>
        <td style="padding:14px 24px;background:#060b16;border-top:1px solid #1e293b">
          <p style="margin:0;color:#475569;font-size:11.5px;line-height:1.5">
            Sent by <strong style="color:#64748b">SpendLens</strong> · MA Emperor scanner · 1-hour timeframe.
            Automated alert, not investment advice.
          </p>
        </td>
      </tr>
    </table>
  </div>`
}

// One template per timeframe. Add a timeframe here when you add one to
// server/timeframes.js; unknown timeframes fall back to the daily template.
const TEMPLATES = {
  '1d': renderDaily,
  '1h': renderHourly,
}


/**
 * Build the subject/html/text for a signal alert. The TIMEFRAME picks the
 * template and leads the subject line; the source list picks the ribbon and the
 * "why you're seeing this" copy. Pure — no side effects.
 * @param {{symbol:string, price:number, currency:string, signalTime:number, yahooSymbol:string, signalType?:'buy'|'sell', source?:'watchlist'|'forecast', timeframe?:'1d'|'1h'}} alert
 */
export function buildSignalEmail(alert: SignalAlert) {
  const signal = (SIGNAL_PRESETS as any)[alert.signalType as string] || SIGNAL_PRESETS.buy
  const source = (SOURCE_PRESETS as any)[alert.source as string] || SOURCE_PRESETS.watchlist
  const timeframe = (TIMEFRAME_PRESETS as any)[alert.timeframe as string] || TIMEFRAME_PRESETS['1d']
  const prefix = alert.currency === 'CAD' ? 'C$' : '$'
  const priceText = `${prefix}${alert.price.toFixed(2)}`
  const when = new Date(alert.signalTime * 1000).toUTCString()
  const tvUrl = `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(alert.yahooSymbol || alert.symbol)}`

  const view = {
    symbol: alert.symbol,
    signal,
    source,
    timeframe,
    priceText,
    currency: alert.currency,
    when,
    tvUrl,
  }
  const render = (TEMPLATES as any)[timeframe.id] || renderDaily
  const html = render(view)

  const text =
    `[${timeframe.subjectTag}] ${signal.label.toUpperCase()} signal — ${alert.symbol}\n` +
    `${signal.crossing} on the ${timeframe.chartLabel} chart.\n` +
    `Timeframe: ${timeframe.label} — ${timeframe.note}\n` +
    `List: ${source.label}\n` +
    `Price at signal: ${priceText} ${alert.currency}\n` +
    `Signal bar (UTC): ${when}\n` +
    `Chart: ${tvUrl}\n\n` +
    `Sent by SpendLens · MA Emperor scanner. Not investment advice.`

  // Timeframe leads the title so it is unmistakable in the inbox list.
  const subject =
    `[${timeframe.subjectTag}] ${signal.emoji} ${signal.label} ${alert.symbol} @ ${priceText} ` +
    `— ${source.emoji} ${source.label} · MA Emperor`
  return { subject, html, text }
}


type Env = Record<string, string | undefined>
const envRecipients = (env: Env) => (env.ALERT_EMAIL_TO || env.SMTP_USER || '').split(/[,;]/).map(s => s.trim()).filter(Boolean)

export function createMailer(env: Env, getRecipients?: () => string[] | null) {
  const sender = env.ALERT_EMAIL_FROM || env.SMTP_USER || ''
  const recipients = () => getRecipients?.() ?? envRecipients(env)
  const configured = () => Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS)
  let transporter: Promise<Transporter | null> | null = null

  const getTransporter = () => {
    if (!configured()) return Promise.resolve(null)
    transporter ??= (async () => {
      const t = nodemailer.createTransport({
        host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), secure: String(env.SMTP_SECURE).toLowerCase() === 'true',
        // Gmail app passwords are shown as "xxxx xxxx xxxx xxxx": strip the spaces
        auth: { user: env.SMTP_USER, pass: String(env.SMTP_PASS).replace(/\s+/g, '') },
      })
      try { await t.verify(); console.log(`[mailer] SMTP ready (${env.SMTP_HOST} as ${env.SMTP_USER})`) }
      catch (e) { console.error(`[mailer] SMTP verify FAILED, alerts will not send: ${(e as Error).message}`) }
      return t
    })()
    return transporter
  }

  // Headers that mark this as a legitimate, unsubscribable notification (Gmail weighs List-Unsubscribe heavily)
  const headers = () => ({
    'List-Unsubscribe': `<mailto:${sender}?subject=unsubscribe%20SpendLens%20alerts>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    'X-Entity-Ref-ID': `spendlens-${Date.now()}`,
  })

  /** One message per recipient (Gmail treats 1:1 mail better, and recipients do not see each other). True if at least one went out. */
  async function deliver(to: string[], msg: { subject: string; text: string; html?: string }) {
    const t = await getTransporter()
    if (!t || to.length === 0) return false
    const results = await Promise.allSettled(to.map(addr => t.sendMail({ from: sender, to: addr, replyTo: sender, headers: headers(), ...msg })))
    for (const r of results) if (r.status === 'rejected') console.error(`[mailer] send failed for one recipient: ${r.reason?.message || r.reason}`)
    return results.some(r => r.status === 'fulfilled')
  }

  return {
    configured, recipients,
    verify: async () => { await getTransporter() },
    /** Send a buy/sell alert to every ALERT_EMAIL_TO address, or only to `onlyTo` (used for tests). */
    async sendSignalAlert(alert: SignalAlert, onlyTo?: string[]) {
      if (!includeTimeframe(alert.timeframe ?? '1d', env)) return false
      return deliver(onlyTo ?? recipients(), buildSignalEmail(alert))
    },
    /** A personal email to one person, with replies going to you. Throws when it could not be handed to the mail server. */
    async sendPersonal(m: { to: string; subject: string; text: string; html?: string; attachments?: { filename: string; content: Buffer; contentType: string; cid?: string }[]; replyTo?: string; fromName?: string }) {
      const t = await getTransporter()
      if (!t) throw new Error('Email is not set up')
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      const html = m.html ?? `<div style="font:15px/1.55 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#0f172a;max-width:620px"><h2 style="font-size:20px;margin:0 0 16px">${esc(m.subject)}</h2><div style="white-space:pre-wrap">${esc(m.text)}</div></div>`
      await t.sendMail({ from: m.fromName ? { name: m.fromName, address: sender } : sender, to: m.to, replyTo: m.replyTo || sender, subject: m.subject, text: m.text, html, ...(m.attachments ? { attachments: m.attachments } : {}) })
    },
    sendNotice: (subject: string, text: string, to?: string[]) => deliver(to ?? recipients(), { subject, text }),
  }
}
