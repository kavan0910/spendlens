import { fetchJson, UA } from './yahoo.ts'
import type { TopRank } from './store.ts'

/* Analyst forecast from TradingView's public scanner, and the TipRanks top analyst stocks list. */

const EXCHANGES: Record<string, string[]> = { NASDAQ: ['NASDAQ'], NYSE: ['NYSE'], AMEX: ['AMEX', 'ARCA'], ARCA: ['ARCA', 'AMEX'], TSX: ['TSX'], TSXV: ['TSXV'], CSE: ['CSE'], NEO: ['NEO'] }
const normExchange = (v = '') => String(v).toUpperCase().replace(/\s+/g, '').replace('NASDAQGS', 'NASDAQ').replace('NASDAQCM', 'NASDAQ').replace('NASDAQGM', 'NASDAQ').replace('NYSEARCA', 'ARCA')
const canonical = (s = '') => String(s).trim().toUpperCase().replace(/\.TO$/, '')

const FIELDS = [
  'close', 'currency', 'description', 'price_target_average', 'price_target_high', 'price_target_low', 'price_target_median', 'price_target_estimates_num',
  'recommendation_mark', 'recommendation_total', 'recommendation_buy', 'recommendation_hold', 'recommendation_sell',
  'earnings_per_share_fq', 'earnings_per_share_forecast_next_fq', 'earnings_per_share_fy', 'earnings_per_share_forecast_next_fy',
  'total_revenue_fq', 'revenue_forecast_next_fq', 'total_revenue_fy', 'revenue_forecast_next_fy', 'price_52_week_high', 'price_52_week_low',
].join(',')

const n = (v: unknown) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null)
const ratingLabel = (mark: number | null) => mark == null ? 'No rating' : mark < 1.5 ? 'Strong Buy' : mark < 2.5 ? 'Buy' : mark < 3.5 ? 'Neutral' : mark < 4.5 ? 'Sell' : 'Strong Sell'

function candidates(symbol: string, exchangeHint = '') {
  const upper = String(symbol).trim().toUpperCase()
  const base = canonical(upper).replace(/-USD$/, '')
  const hint = normExchange(exchangeHint)
  const fromSuffix = upper.endsWith('.TO') ? ['TSX'] : upper.endsWith('.V') ? ['TSXV'] : []
  const list = [...fromSuffix, ...(EXCHANGES[hint] || (hint ? [hint] : [])), 'NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'TSX', 'TSXV']
  return [...new Set(list)].filter(Boolean).map(exchange => ({ exchange, base, scannerSymbol: `${exchange}:${base}` }))
}

export async function fetchForecast(symbol: string, exchangeHint = '') {
  for (const c of candidates(symbol, exchangeHint)) {
    try {
      const r = await fetch(`https://scanner.tradingview.com/symbol?symbol=${encodeURIComponent(c.scannerSymbol)}&fields=${FIELDS}&no_404=true&label-product=symbols-forecast`, {
        headers: { accept: 'application/json', origin: 'https://www.tradingview.com', referer: 'https://www.tradingview.com/', 'user-agent': UA },
        signal: AbortSignal.timeout(9000),
      })
      if (!r.ok) continue
      const d: any = await r.json()
      if (!d || d.close == null) continue
      const current = Number(d.close), average = n(d.price_target_average)
      const mark = n(d.recommendation_mark)
      return {
        symbol: c.base, scannerSymbol: c.scannerSymbol, exchange: c.exchange, name: d.description || c.base, currency: d.currency || 'USD',
        sourceUrl: `https://www.tradingview.com/symbols/${c.exchange}-${c.base}/forecast/`,
        price: { current, week52High: n(d.price_52_week_high), week52Low: n(d.price_52_week_low) },
        priceTarget: { low: n(d.price_target_low), average, median: n(d.price_target_median), high: n(d.price_target_high), estimatesNum: n(d.price_target_estimates_num), upsidePct: average && current ? ((average - current) / current) * 100 : null },
        rating: { mark, label: ratingLabel(mark), total: n(d.recommendation_total), buy: n(d.recommendation_buy), hold: n(d.recommendation_hold), sell: n(d.recommendation_sell) },
        eps: { lastQuarter: n(d.earnings_per_share_fq), nextQuarterEstimate: n(d.earnings_per_share_forecast_next_fq), lastYear: n(d.earnings_per_share_fy), nextYearEstimate: n(d.earnings_per_share_forecast_next_fy) },
        revenue: { lastQuarter: n(d.total_revenue_fq), nextQuarterEstimate: n(d.revenue_forecast_next_fq), lastYear: n(d.total_revenue_fy), nextYearEstimate: n(d.revenue_forecast_next_fy) },
      }
    } catch { /* try the next exchange */ }
  }
  return null
}

const SECTOR_FIX: [RegExp, string][] = [[/consumerdefensive/gi, 'Consumer Defensive'], [/consumercyclical/gi, 'Consumer Cyclical'], [/communicationservices/gi, 'Communication Services'], [/healthcare/gi, 'Health Care'], [/informationtechnology/gi, 'Information Technology']]

export function normalizeTopRank(stock: any, index: number): TopRank {
  const price = Number(stock.price || 0)
  const target = Number(stock.analystRatings?.bestConsensus?.priceTarget?.value ?? stock.target ?? 0)
  const consensus = String(stock.analystRatings?.consensus?.id || 'n/a')
  const smartRaw = typeof stock.smartScore === 'number' ? stock.smartScore : stock.smartScore?.value
  let sectorLabel = String(stock.sector || 'N/A')
  for (const [re, to] of SECTOR_FIX) sectorLabel = sectorLabel.replace(re, to)
  sectorLabel = sectorLabel.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b\w/g, c => c.toUpperCase())
  return {
    ticker: stock.ticker, name: stock.name || stock.ticker, rank: index + 1, price, target,
    impliedUpside: price > 0 && target > 0 ? ((target - price) / price) * 100 : 0,
    sector: stock.sector || '', sectorLabel, consensus,
    consensusFormatted: consensus.replace(/([A-Z])/g, ' $1').replace(/[_-]/g, ' ').trim().toUpperCase() || 'N/A',
    smartScore: smartRaw ? Math.round(smartRaw) : 0,
  }
}

export async function fetchTopRanks(): Promise<TopRank[]> {
  const data = await fetchJson(`https://tr-cdn.tipranks.com/research/prod/screener/analysts-top-stocks/payload.json?ver=${Date.now()}`, 15000)
  return (data?.TopRatedStocks?.data?.stocks || []).map((s: any, i: number) => normalizeTopRank(s, i)).filter((s: TopRank) => s.ticker)
}
