import type { AnalysisBand } from './bands'
import { finite, type AnalysisSeries } from './types'

// The health history of a panel: the state its series were in over the range the panel already holds, from the panel's own
// threshold steps. No read, no model; a segment holds a name, two times and a level, no value (C1, C7).

export type Severity = 'ok' | 'warn' | 'crit' | 'none'

export interface HealthSegment {
  // 0 = below every step, 1.. = steps reached, -1 = no value in this stretch
  level: number
  severity: Severity
  // seconds since 1970; a segment ends where the next one starts
  from: number
  to: number
  // the series that stood highest at the first time of the stretch (empty for none)
  series: string
}

export interface HealthSteps {
  mode?: string
  steps: { value?: number | null; color?: string }[]
}

/** What a step colour says: red is crit, orange and yellow warn, green and the cool colours ok; undefined for a colour not recognised. */
export function severityOfColor(color: string | undefined): Exclude<Severity, 'none'> | undefined {
  const c = (color ?? '').trim().toLowerCase()
  if (!c) return undefined
  if (c === 'transparent') return 'ok'
  let hue: number | undefined
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(c)
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(c)
  if (hex || rgb) {
    const h = hex ? (hex[1].length === 3 ? hex[1].replace(/./g, (x) => x + x) : hex[1]) : ''
    const [r, g, b] = hex ? [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) : [Number(rgb![1]), Number(rgb![2]), Number(rgb![3])]
    const max = Math.max(r, g, b)
    const d = max - Math.min(r, g, b)
    if (d < 24) return 'ok'
    hue = max === r ? (((g - b) / d + 6) % 6) * 60 : max === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60
    return hue < 20 || hue >= 340 ? 'crit' : hue < 75 ? 'warn' : 'ok'
  }
  if (/red|rose|crimson/.test(c)) return 'crit'
  if (/orange|yellow|amber|gold/.test(c)) return 'warn'
  if (/green|blue|purple|teal|cyan|lime|indigo|violet|white|gray|grey|black/.test(c)) return 'ok'
  return undefined
}

/** The levels of the steps: the values each level starts at (ascending) and the colour each level is drawn with (index 0 = below every value). */
function stepsOf(t: HealthSteps | undefined): { values: number[]; colors: (string | undefined)[] } {
  if (!t || (t.mode && t.mode !== 'absolute')) return { values: [], colors: [] }
  const rest = t.steps
    .slice(1)
    .filter((s): s is { value: number; color?: string } => typeof s.value === 'number' && Number.isFinite(s.value))
    .sort((a, b) => a.value - b.value)
  return { values: rest.map((s) => s.value), colors: [t.steps[0]?.color, ...rest.map((s) => s.color)] }
}

/** The values a level starts at: the finite values of the steps after the first, ascending. Percentage mode has none. */
export const stepValues = (t: HealthSteps | undefined): number[] => stepsOf(t).values

export const levelOf = (v: number, steps: number[]): number => steps.filter((s) => v >= s).length

/** A level's severity by position alone: the top step is crit, the ones below warn, below every step ok. */
export function severityOf(level: number, top: number): Severity {
  if (level < 0) return 'none'
  if (level === 0) return 'ok'
  return level >= top ? 'crit' : 'warn'
}

/** A level's severity by the colour of its step (what the panel draws), by position where the colour is not one we know. */
export function severityOfStep(level: number, top: number, colors: (string | undefined)[]): Severity {
  if (level < 0) return 'none'
  return severityOfColor(colors[level]) ?? severityOf(level, top)
}

/**
 * Whether the strip is offered: the panel has threshold steps to judge by, draws them (`drawn`, false where the panel's
 * thresholds style is off: imported steps that are only defaults), and at least one series has two points.
 */
export const healthOffered = (t: HealthSteps | undefined, series: AnalysisSeries[], drawn = true): boolean =>
  drawn && stepValues(t).length > 0 && series.some((s) => s.times.length >= 2)

/**
 * The strip: at each time the highest level any series reached, joined into runs of one level. A time where no series has a
 * value is a stretch of its own (level -1). Nothing is returned without steps or without two times. The last stretch ends
 * one typical gap after the last time, so no stretch has no width.
 */
export function healthSegments(series: AnalysisSeries[], t: HealthSteps | undefined): HealthSegment[] {
  const { values: steps, colors } = stepsOf(t)
  if (steps.length === 0) return []
  const top = steps.length
  const rank = (l: number): number => ({ none: -1, ok: 0, warn: 1, crit: 2 })[severityOfStep(l, top, colors)]
  const worse = (a: number, b: number): boolean => rank(a) > rank(b) || (rank(a) === rank(b) && a > b)
  const at = new Map<number, { level: number; series: string }>()
  for (const s of series) {
    const n = Math.min(s.times.length, s.values.length)
    for (let i = 0; i < n; i++) {
      const time = s.times[i]
      if (!Number.isFinite(time)) continue
      const v = s.values[i]
      const cur = at.get(time)
      if (!finite(v)) {
        if (!cur) at.set(time, { level: -1, series: '' })
        continue
      }
      const level = levelOf(v, steps)
      if (!cur || worse(level, cur.level)) at.set(time, { level, series: s.name })
    }
  }
  const times = [...at.keys()].sort((a, b) => a - b)
  if (times.length < 2) return []
  const gaps = times.slice(1).map((x, i) => x - times[i]).sort((a, b) => a - b)
  const gap = gaps[Math.floor(gaps.length / 2)]
  const out: HealthSegment[] = []
  for (let i = 0; i < times.length; i++) {
    const p = at.get(times[i])!
    const last = out[out.length - 1]
    const next = i + 1 < times.length ? times[i + 1] : times[i] + gap
    if (last && last.level === p.level) {
      last.to = next
      if (!last.series) last.series = p.series
      continue
    }
    if (last) last.to = times[i]
    out.push({ level: p.level, severity: severityOfStep(p.level, top, colors), from: times[i], to: next, series: p.series })
  }
  return out
}

/** The segments that are not ok, as bands for the panel's band list (the same list the unusual stretches fill). */
export function healthBands(segments: HealthSegment[]): AnalysisBand[] {
  return segments
    .filter((s) => s.severity === 'warn' || s.severity === 'crit')
    .map((s) => ({ kind: 'health' as const, series: s.series, from: s.from, to: s.to }))
}

const RANK: Record<Severity, number> = { none: -1, ok: 0, warn: 1, crit: 2 }

/** The stretches worth a look, newest first, at most `max`: where it was worst and since when. */
export function worstFirst(segments: HealthSegment[], max = 5): HealthSegment[] {
  return segments
    .filter((s) => s.severity === 'warn' || s.severity === 'crit')
    .sort((a, b) => RANK[b.severity] - RANK[a.severity] || b.level - a.level || b.from - a.from)
    .slice(0, max)
}
