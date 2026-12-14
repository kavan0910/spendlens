/* Headline sentiment: a transparent word-list score. It reads headlines only (not the articles) and is a rough signal, not analysis. */

const POSITIVE = ['surge', 'surges', 'soar', 'soars', 'rally', 'rallies', 'jump', 'jumps', 'gain', 'gains', 'rise', 'rises', 'climb', 'climbs', 'record', 'beat', 'beats', 'strong', 'upgrade', 'upgrades', 'outperform', 'bullish', 'growth', 'profit', 'profits', 'boost', 'boosts', 'win', 'wins', 'top pick', 'buy rating', 'raises dividend', 'dividend hike', 'optimism', 'recovery', 'rebound', 'rebounds', 'breakthrough', 'approval', 'approved', 'expands', 'tops']
const NEGATIVE = ['plunge', 'plunges', 'tumble', 'tumbles', 'slump', 'slumps', 'fall', 'falls', 'drop', 'drops', 'sink', 'sinks', 'crash', 'selloff', 'sell-off', 'miss', 'misses', 'weak', 'downgrade', 'downgrades', 'underperform', 'bearish', 'loss', 'losses', 'lawsuit', 'probe', 'investigation', 'recall', 'cut', 'cuts', 'warning', 'warns', 'fear', 'fears', 'risk', 'risks', 'layoffs', 'bankruptcy', 'fraud', 'decline', 'declines', 'slide', 'slides', 'volatile', 'turmoil', 'recession', 'tariff', 'tariffs', 'sell rating', 'halt', 'delays', 'fine', 'fined']

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9\- ]+/g, ' ')
const count = (text: string, list: string[]) => list.reduce((a, w) => a + (new RegExp(`(^|\\s)${w.replace('-', '\\-')}(?=\\s|$)`).test(text) ? 1 : 0), 0)

/** -1 (all negative words) .. +1 (all positive words); 0 when none or balanced. */
export function scoreHeadline(title: string): number {
  const t = ` ${words(title)} `.trim()
  const p = count(t, POSITIVE), n = count(t, NEGATIVE)
  return p + n === 0 ? 0 : (p - n) / (p + n)
}

export interface Headline { title: string; url: string; source: string; published: string }
export interface SentimentSummary { score: number; label: 'Positive' | 'Mixed' | 'Negative' | 'No news'; n: number; positive: number; negative: number; neutral: number }

/** Recent headlines count more (half-life about 5 days). */
export function summarizeSentiment(headlines: Headline[], now = Date.now()): SentimentSummary {
  if (!headlines.length) return { score: 0, label: 'No news', n: 0, positive: 0, negative: 0, neutral: 0 }
  let ws = 0, tot = 0, positive = 0, negative = 0, neutral = 0
  for (const h of headlines) {
    const s = scoreHeadline(h.title)
    const w = Math.pow(0.5, Math.max(0, now - Date.parse(h.published)) / (5 * 864e5))
    ws += w; tot += w * s
    if (s > 0.15) positive++; else if (s < -0.15) negative++; else neutral++
  }
  const score = ws ? tot / ws : 0
  return { score, label: score >= 0.15 ? 'Positive' : score <= -0.15 ? 'Negative' : 'Mixed', n: headlines.length, positive, negative, neutral }
}
