/**
 * Scan timeframes shared by the scanner (which candles to fetch) and the mailer (how to label the alert).
 *  - freshMaxAgeSec: a crossover older than this is never emailed (no blasting stale signals after downtime)
 *  - dropUnclosedBar: intraday bars repaint while forming, so a cross is only trusted on a CLOSED bar
 */
export interface ScanTimeframe {
  id: string; label: string; chartLabel: string; subjectTag: string; interval: string
  lookbackDays: number; barSeconds: number; freshMaxAgeSec: number; dropUnclosedBar: boolean
}
type Env = Record<string, string | undefined>

const bool = (v: string | undefined, fallback = false) => (v == null ? fallback : v.trim().toLowerCase() === 'true')
const ids = (raw: string | undefined) => String(raw ?? '').split(',').map(s => s.trim()).filter(Boolean)

export function timeframes(env: Env): Record<string, ScanTimeframe> {
  return {
    '1d': {
      id: '1d', label: 'Daily', chartLabel: 'daily', subjectTag: 'Daily', interval: '1d', lookbackDays: 400, barSeconds: 86400,
      freshMaxAgeSec: Number(env.SIGNAL_FRESH_DAYS || 4) * 86400,
      dropUnclosedBar: bool(env.SIGNAL_DAILY_CLOSED_ONLY, false),   // alerts on today's forming bar unless told otherwise
    },
    '1h': {
      id: '1h', label: '1-Hour', chartLabel: '1-hour', subjectTag: '1-Hour', interval: '60m', lookbackDays: 120, barSeconds: 3600,
      freshMaxAgeSec: Number(env.SIGNAL_FRESH_HOURS_1H || 8) * 3600, dropUnclosedBar: true,
    },
  }
}

export function includeTimeframe(id: string, env: Env): boolean {
  const t = String(id || '').trim()
  if (!t || !timeframes(env)[t]) return false
  if (t === '1h' && bool(env.DISABLE_1H_SIGNAL_EMAILS, false)) return false
  return !new Set(ids(env.DISABLE_SIGNAL_TIMEFRAMES || env.DISABLED_SIGNAL_TIMEFRAMES)).has(t)
}

/** Which timeframes each scan pass covers (SCAN_TIMEFRAME_IDS, default 1d,1h; 1h is dropped when DISABLE_1H_SIGNAL_EMAILS=true). */
export function activeTimeframes(env: Env): ScanTimeframe[] {
  const all = timeframes(env)
  const raw = env.SCAN_TIMEFRAME_IDS || (bool(env.DISABLE_1H_SIGNAL_EMAILS, false) ? '1d' : '1d,1h')
  const picked = ids(raw).filter(id => includeTimeframe(id, env)).map(id => all[id])
  return picked.length ? picked : [all['1d']]
}

export const resolveTimeframe = (id: string, env: Env): ScanTimeframe | null => (includeTimeframe(id, env) ? timeframes(env)[id] : null)
