/**
 * MA Emperor (insiliconot) — TradingView Pine indicator ported to TypeScript.
 *
 * The original is a Pine v3 study that plots up to 9 moving averages of a
 * configurable "type" and prints a Buy ("P") marker when MA2 crosses above MA3
 * and a Sell ("N") marker when MA2 crosses below MA3.
 *
 * Every moving-average variant below mirrors the Pine implementation so the
 * lines and signals line up with what you see on tradingview.com. Source series
 * is `close` (the Pine script keeps `ha = false`, so ssrc resolves to close).
 *
 * Each variant takes an array of source values and returns an array of the same
 * length, using `null` for warm-up bars where the value is not yet defined.
 */

export type MaType =
  | 'Butterworth_2Pole'
  | 'DEMA'
  | 'EMA'
  | 'Gaussian'
  | 'Geometric_Mean'
  | 'LowPass'
  | 'McGuinley'
  | 'SMA'
  | 'Sine_WMA'
  | 'Smoothed_MA'
  | 'Super_Smoother'
  | 'Triangular_MA'
  | 'Wilders'
  | 'Zero_Lag'

export const MA_TYPES: MaType[] = [
  'Butterworth_2Pole',
  'DEMA',
  'EMA',
  'Gaussian',
  'Geometric_Mean',
  'LowPass',
  'McGuinley',
  'SMA',
  'Sine_WMA',
  'Smoothed_MA',
  'Super_Smoother',
  'Triangular_MA',
  'Wilders',
  'Zero_Lag',
]

type Series = Array<number | null>

const nz = (value: number | null | undefined, fallback = 0): number =>
  value == null || Number.isNaN(value) ? fallback : value

// ---- Simple / exponential building blocks --------------------------------

export function sma(src: number[], len: number): Series {
  const out: Series = new Array(src.length).fill(null)
  if (len <= 0) return out
  let sum = 0
  for (let i = 0; i < src.length; i += 1) {
    sum += src[i]
    if (i >= len) sum -= src[i - len]
    if (i >= len - 1) out[i] = sum / len
  }
  return out
}

// Pine ta.ema: seeds with the first value, then alpha smoothing.
export function ema(src: Array<number | null>, len: number): Series {
  const out: Series = new Array(src.length).fill(null)
  const alpha = 2 / (len + 1)
  let prev: number | null = null
  for (let i = 0; i < src.length; i += 1) {
    const value = src[i]
    if (value == null) {
      out[i] = prev
      continue
    }
    prev = prev == null ? value : alpha * value + (1 - alpha) * prev
    out[i] = prev
  }
  return out
}

function wilders(src: number[], len: number): Series {
  // variant_WiMA: MA = (src + prev*(len-1)) / len, seeded with src.
  const out: Series = new Array(src.length).fill(null)
  let prev: number | null = null
  for (let i = 0; i < src.length; i += 1) {
    prev = prev == null ? src[i] : (src[i] + prev * (len - 1)) / len
    out[i] = prev
  }
  return out
}

function smoothedMa(src: number[], len: number): Series {
  // variant_smoothed: first defined bar seeds with sma, then Wilder smoothing.
  const seed = sma(src, len)
  const out: Series = new Array(src.length).fill(null)
  let prev: number | null = null
  for (let i = 0; i < src.length; i += 1) {
    if (prev == null) {
      if (seed[i] == null) continue
      prev = seed[i]
    } else {
      prev = (prev * (len - 1) + src[i]) / len
    }
    out[i] = prev
  }
  return out
}

function doubleEma(src: number[], len: number): Series {
  // variant_doubleema: 2*ema - ema(ema)
  const e1 = ema(src, len)
  const e2 = ema(e1, len)
  return src.map((_, i) => {
    if (e1[i] == null || e2[i] == null) return null
    return 2 * (e1[i] as number) - (e2[i] as number)
  })
}

function zeroLagEma(src: number[], len: number): Series {
  // variant_zerolagema: d = src + (src - src[lag]); ema(d, len); lag=(len-1)/2
  const lag = Math.round((len - 1) / 2)
  const d = src.map((value, i) => {
    const past = i - lag >= 0 ? src[i - lag] : value
    return value + (value - past)
  })
  return ema(d, len)
}

function superSmoother(src: number[], len: number): Series {
  // variant_supersmoother (Ehlers 2-pole)
  const out: Series = new Array(src.length).fill(null)
  const a1 = Math.exp((-1.414 * Math.PI) / len)
  const b1 = 2 * a1 * Math.cos((1.414 * Math.PI) / len)
  const c2 = b1
  const c3 = -a1 * a1
  const c1 = 1 - c2 - c3
  for (let i = 0; i < src.length; i += 1) {
    const prev1 = nz(out[i - 1] as number)
    const prev2 = nz(out[i - 2] as number)
    out[i] = (c1 * (src[i] + nz(src[i - 1], src[i]))) / 2 + c2 * prev1 + c3 * prev2
  }
  return out
}

function triangularMa(src: number[], length: number): Series {
  // variant_trima: len = ceil((length+1)*0.5); sma(sma(src,len),len)
  const len = Math.ceil((length + 1) * 0.5)
  const inner = sma(src, len)
  const innerClean = inner.map((v) => (v == null ? 0 : v)) as number[]
  const outer = sma(innerClean, len)
  // Mask out warm-up region where the inner sma was still null.
  return outer.map((v, i) => (inner[i] == null ? null : v))
}

function mcGuinley(src: number[], len: number): Series {
  // variant_mg: seed with ema, then McGinley dynamic.
  const seed = ema(src, len)
  const out: Series = new Array(src.length).fill(null)
  let prev: number | null = null
  for (let i = 0; i < src.length; i += 1) {
    if (prev == null) {
      if (seed[i] == null) continue
      prev = seed[i]
    } else {
      const p: number = prev
      const ratio = p === 0 ? 1 : src[i] / p
      prev = p + (src[i] - p) / (len * Math.pow(ratio, 4))
    }
    out[i] = prev
  }
  return out
}

function sineWma(src: number[], length: number): Series {
  // variant_sinewma
  const out: Series = new Array(src.length).fill(null)
  const weights: number[] = []
  let weightSum = 0
  for (let k = 0; k < length; k += 1) {
    const w = Math.sin((k * Math.PI) / (length + 1))
    weights.push(w)
    weightSum += w
  }
  for (let i = 0; i < src.length; i += 1) {
    if (i < length - 1) continue
    let sum = 0
    for (let k = 0; k < length; k += 1) sum += src[i - k] * weights[k]
    out[i] = sum / weightSum
  }
  return out
}

function lowPass(src: number[], len: number): Series {
  // variant_lowPass (Ehlers)
  const out: Series = new Array(src.length).fill(null)
  const a = 2 / (1 + len)
  for (let i = 0; i < src.length; i += 1) {
    const sr = src[i]
    const sr1 = nz(src[i - 1], sr)
    const sr2 = nz(src[i - 2], sr)
    const lp1 = nz(out[i - 1] as number, sr)
    const lp2 = nz(out[i - 2] as number, sr)
    out[i] =
      (a - 0.25 * a * a) * sr +
      0.5 * a * a * sr1 -
      (a - 0.75 * a * a) * sr2 +
      2 * (1 - a) * lp1 -
      (1 - a) * (1 - a) * lp2
  }
  return out
}

function butterworth2Pole(src: number[], p1: number): Series {
  // variant_butt2pole
  const out: Series = new Array(src.length).fill(null)
  const DTR = Math.PI / 180
  const a1 = Math.exp((-Math.sqrt(2) * Math.PI) / p1)
  const b1 = 2 * a1 * Math.cos(DTR * ((Math.sqrt(2) * 180) / p1))
  const cf1 = (1 - b1 + a1 * a1) / 4
  const cf2 = b1
  const cf3 = -a1 * a1
  for (let i = 0; i < src.length; i += 1) {
    const pr = src[i]
    const pr1 = nz(src[i - 1], pr)
    const pr2 = nz(src[i - 2], pr)
    const f1 = nz(out[i - 1] as number, pr)
    const f2 = nz(out[i - 2] as number, pr)
    out[i] = cf1 * (pr + 2 * pr1 + pr2) + cf2 * f1 + cf3 * f2
  }
  return out
}

function geometricMean(src: number[], per: number): Series {
  // variant_geoMean: product of the last `per` values ^ (1/per)
  const out: Series = new Array(src.length).fill(null)
  for (let i = 0; i < src.length; i += 1) {
    if (i < per) {
      out[i] = src[i]
      continue
    }
    let g = Math.pow(Math.abs(src[i]), 1 / per)
    for (let k = 1; k < per; k += 1) g *= Math.pow(Math.abs(src[i - k]), 1 / per)
    out[i] = g
  }
  return out
}

// ---- Gaussian (Ehlers multi-pole) ----------------------------------------

const factorial = (num: number): number => {
  let a = 1
  const n = num <= 1 ? 1 : num
  for (let i = 1; i <= n; i += 1) a *= i
  return a
}

function gaussian(src: number[], lag: number, poles: number): Series {
  const out: Series = new Array(src.length).fill(null)
  const beta =
    (1 - Math.cos((2 * Math.PI) / lag)) / (Math.pow(Math.sqrt(2), 2 / poles) - 1)
  const alfa = -beta + Math.sqrt(beta * beta + 2 * beta)
  const P = Math.max(1, Math.min(14, Math.round(poles)))

  for (let i = 0; i < src.length; i += 1) {
    const pre = nz(src[i]) * Math.pow(alfa, P)
    let result = 0
    let sign = 1
    const maxR = Math.max(Math.min(P, i), 1)
    for (let r = 1; r <= maxR; r += 1) {
      const mult = factorial(P) / (factorial(P - r) * factorial(r))
      const matPo = Math.pow(1 - alfa, r)
      const prev = nz(out[i - r] as number, 0)
      result += sign * mult * matPo * prev
      sign *= -1
    }
    out[i] = pre + result
  }
  return out
}

// ---- Dispatcher -----------------------------------------------------------

export const GAUSS_POLES_DEFAULT = 3

export function movingAverage(
  type: MaType,
  src: number[],
  len: number,
  gaussPoles = GAUSS_POLES_DEFAULT
): Series {
  switch (type) {
    case 'EMA':
      return ema(src, len)
    case 'SMA':
      return sma(src, len)
    case 'Wilders':
      return wilders(src, len)
    case 'Smoothed_MA':
      return smoothedMa(src, len)
    case 'DEMA':
      return doubleEma(src, len)
    case 'Zero_Lag':
      return zeroLagEma(src, len)
    case 'Super_Smoother':
      return superSmoother(src, len)
    case 'Triangular_MA':
      return triangularMa(src, len)
    case 'McGuinley':
      return mcGuinley(src, len)
    case 'Sine_WMA':
      return sineWma(src, len)
    case 'LowPass':
      return lowPass(src, len)
    case 'Butterworth_2Pole':
      return butterworth2Pole(src, len)
    case 'Gaussian':
      return gaussian(src, len, gaussPoles)
    case 'Geometric_Mean':
      return geometricMean(src, len)
    default:
      return sma(src, len)
  }
}

// ---- Signal detection -----------------------------------------------------

export interface MaLine {
  id: string
  title: string
  length: number
  color: string
  enabled: boolean
  values: Series
}

export interface Signal {
  index: number
  time: number
  type: 'buy' | 'sell'
  price: number
}

export interface EmperorSettings {
  type: MaType
  lengths: number[] // 9 lengths: len1..len5, lenrib..lenrib4
  enabled: boolean[] // 9 toggles
  gaussPoles: number
}

// Colors mirror the Pine plot palette (c1..c5).
export const MA_COLORS = ['#44E2D6', '#DDD10D', '#0AA368', '#E0670E', '#AB40B2', '#AB40B2', '#AB40B2', '#AB40B2', '#AB40B2']
export const MA_TITLES = ['MA 1', 'MA 2', 'MA 3', 'MA 4', 'MA 5', 'IB', '2B', '21b', '22b']

export const DEFAULT_EMPEROR_SETTINGS: EmperorSettings = {
  type: 'EMA',
  lengths: [8, 13, 21, 55, 89, 120, 121, 200, 221],
  enabled: [true, true, true, false, false, false, false, false, false],
  gaussPoles: GAUSS_POLES_DEFAULT,
}

// ---- 6 EMA Emperor --------------------------------------------------------
// Six EMAs of the source (default close). Colors mirror the Pine plot() calls
// (red / green / blue / black / yellow / purple), tuned for a light chart.

export const SIX_EMA_LENGTHS = [8, 13, 21, 55, 180, 200]
export const SIX_EMA_COLORS = ['#ef4444', '#16a34a', '#2563eb', '#0f172a', '#ca8a04', '#9333ea']
export const SIX_EMA_TITLES = ['Entry', 'Fast', 'Medium', 'Slow', 'Slower', 'Slowest']

/** Compute the 6 EMA Emperor lines over a candle series. */
export function computeSixEma(candles: Array<{ close: number }>): MaLine[] {
  const closes = candles.map((c) => c.close)
  return SIX_EMA_LENGTHS.map((len, index) => ({
    id: `ema6-${index + 1}`,
    title: `${SIX_EMA_TITLES[index]} (${len})`,
    length: len,
    color: SIX_EMA_COLORS[index],
    enabled: true,
    values: ema(closes, len),
  }))
}

/**
 * `crossover(a, b)` — a was <= b on the previous bar and > b on this bar.
 */
const crossover = (a: Series, b: Series, i: number): boolean => {
  if (i < 1) return false
  const a0 = a[i]
  const a1 = a[i - 1]
  const b0 = b[i]
  const b1 = b[i - 1]
  if (a0 == null || a1 == null || b0 == null || b1 == null) return false
  return a1 <= b1 && a0 > b0
}

const crossunder = (a: Series, b: Series, i: number): boolean => {
  if (i < 1) return false
  const a0 = a[i]
  const a1 = a[i - 1]
  const b0 = b[i]
  const b1 = b[i - 1]
  if (a0 == null || a1 == null || b0 == null || b1 == null) return false
  return a1 >= b1 && a0 < b0
}

export interface EmperorResult {
  lines: MaLine[]
  signals: Signal[]
  ma2: Series
  ma3: Series
}

/**
 * Compute the full MA Emperor indicator over a candle series.
 * Buy signal = MA2 (len2, default 13) crosses above MA3 (len3, default 21).
 */
export function computeEmperor(
  candles: Array<{ time: number; close: number }>,
  settings: EmperorSettings = DEFAULT_EMPEROR_SETTINGS
): EmperorResult {
  const closes = candles.map((c) => c.close)
  const lines: MaLine[] = settings.lengths.map((len, index) => ({
    id: `ma${index + 1}`,
    title: MA_TITLES[index],
    length: len,
    color: MA_COLORS[index],
    enabled: settings.enabled[index],
    values: movingAverage(settings.type, closes, len, settings.gaussPoles),
  }))

  const ma2 = lines[1].values
  const ma3 = lines[2].values
  // Ignore crossovers inside the warm-up region: both MAs seed from the first
  // close and jitter until enough bars have formed, which can print a spurious
  // early cross that isn't a real signal.
  const warmup = Math.max(settings.lengths[1], settings.lengths[2])
  const signals: Signal[] = []
  for (let i = warmup; i < candles.length; i += 1) {
    if (crossover(ma2, ma3, i)) {
      signals.push({ index: i, time: candles[i].time, type: 'buy', price: candles[i].close })
    } else if (crossunder(ma2, ma3, i)) {
      signals.push({ index: i, time: candles[i].time, type: 'sell', price: candles[i].close })
    }
  }

  return { lines, signals, ma2, ma3 }
}
