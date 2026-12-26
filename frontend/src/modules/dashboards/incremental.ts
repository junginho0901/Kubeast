// Incremental refresh (Grafana's Prometheus "incremental querying", SigNoz's bucket cache): a range query read before is
// held in this tab, and the next read of the same query and step that moves on in time asks the store only for the end
// of the range, from a little before the end held (the overlap, because the newest samples are the ones a late scrape
// or a rule changes), and puts that onto what is held. Each person's tab does it for itself: nothing is shared between
// people (no server cache, A-14) and nothing is kept past the tab or the sign-in.
//
// The key holds the cluster, the store's name (`source`, empty = the cluster's default store) and the query with its
// step, never the range: two stores never trade a series, and the held range moves.

import { onSessionChange } from '@/services/auth'

/** What Grafana's Prometheus data source re-reads of the end of a range on an incremental refresh (10 m). */
export const OVERLAP_SECONDS = 600
/** The most series a held read keeps; a read with more is not held (the store cut it, a merge could not tell which). */
export const HELD_SERIES_MAX = 200
/** The most points all held reads keep together; the least recently used go first. */
export const HELD_POINTS_MAX = 400_000

// the pool leaves out a sample that is not a number, so a point always has a value
interface Point {
  t: number
  v: number
}
interface HeldSeries {
  metric: Record<string, string>
  points: Point[]
}
interface Held {
  start: number
  end: number
  series: HeldSeries[]
  points: number
  // the namespaces the answer was held to (the pool names them for a person limited to some), as one string
  scope: string
  // what the store warned about the part of the range a read gave, kept while that part is still held: [from, to) in seconds
  // info: a remark of the store (infos), not a warning
  warned: { text: string; from: number; to: number; info?: true }[]
}

/** The most warnings an answer lists (the server keeps 5 of each read). */
const WARNED_MAX = 5

/** The held warnings and infos of an answer's part [from, to), and back as the answer's two lists. */
const heldSaid = (a: Pick<RangeAnswer, 'warnings' | 'infos'>, from: number, to: number): Held['warned'] => [
  ...(a.warnings ?? []).map((text) => ({ text, from, to })),
  ...(a.infos ?? []).map((text) => ({ text, from, to, info: true as const })),
]

/** An info without the buckets, samples and times Prometheus (3.10 on) writes into histogram_quantile's: each read words the same one anew. */
const infoKey = (text: string) => text.replace(/, from buckets .*$/s, '')

function saidOf(warned: Held['warned']): Pick<RangeAnswer, 'warnings' | 'infos'> {
  // each text once, the newest wording first (the list starts with the tail's)
  const textsOf = (info: boolean) => {
    const seen = new Set<string>()
    return warned.filter((w) => {
      if (!!w.info !== info) return false
      const key = info ? infoKey(w.text) : w.text
      return !seen.has(key) && !!seen.add(key)
    }).map((w) => w.text).slice(0, WARNED_MAX)
  }
  const warnings = textsOf(false)
  const infos = textsOf(true)
  return { ...(warnings.length > 0 ? { warnings } : {}), ...(infos.length > 0 ? { infos } : {}) }
}

export interface RangeKey {
  cluster: string
  // the store's name; unset or '' is the cluster's default store (docs: DESIGN-multi-store 4.2)
  source?: string
  expr: string
  step: number
  // the namespaces the read is narrowed to (a dashboard's scope for a person limited to namespaces); none for any other read
  namespaces?: string[]
}

export interface RangeAsk extends RangeKey {
  start: number
  end: number
}

/** The answer of a range read as the pool gives it. */
export interface RangeAnswer {
  available: boolean
  results?: { metric?: Record<string, string>; points?: Point[] }[]
  more?: number
  samples?: number
  namespaces?: string[]
  outOfScope?: string[]
  // what the store said about the read; of a read through what is held, also what it said about the held part still in range
  warnings?: string[]
  // the store's remarks on the query, carried as the warnings are
  infos?: string[]
}

/** What one read cost: the points of the whole range, the points it asked the store for, and whether it was a tail. */
export interface IncrementalRead {
  answer: RangeAnswer
  wholePoints: number
  askedPoints: number
  incremental: boolean
}

const held = new Map<string, Held>()
let heldPoints = 0

/** The key of what is held for a range query: the range is not in it. */
export const heldKey = (k: RangeKey): string =>
  JSON.stringify(k.namespaces?.length ? [k.cluster, k.source ?? '', k.expr, k.step, k.namespaces.join(',')] : [k.cluster, k.source ?? '', k.expr, k.step])

/** Forgets everything held (a sign-out or another sign-in; the tests). */
export function clearHeldReads(): void {
  held.clear()
  heldPoints = 0
}
onSessionChange(clearHeldReads)

const labelsKey = (m: Record<string, string>) => JSON.stringify(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

/** How much of the end of the held range a refresh asks again: 10 m, half a short range, never under two steps. */
export function overlapOf(start: number, end: number, step: number): number {
  return Math.max(2 * step, Math.min(OVERLAP_SECONDS, Math.floor((end - start) / 2)))
}

/**
 * Whether the answer at a step depends on the range it was asked for: `@ start()` and `@ end()` are the range's own
 * ends, so a tail put onto an older read would mix two ends. Such a query is always read whole (every other part of a
 * query, `offset` and a subquery too, is evaluated at each step's own time, whatever the range).
 */
export const dependsOnRange = (expr: string): boolean => /@\s*(start|end)\s*\(\s*\)/.test(expr)

const scopeOf = (namespaces?: string[]): string => JSON.stringify([...(namespaces ?? [])].sort())

/**
 * Where a read of `ask` starts when what is held can answer the rest: a step-aligned time in [ask.start, ask.end], or
 * null for a whole read (nothing held, the range moved back or does not touch what is held, the steps do not line up,
 * or what is held would be asked again whole anyway).
 */
export function tailStart(h: Pick<Held, 'start' | 'end'> | undefined, ask: RangeAsk): number | null {
  if (!h || ask.end < h.end || ask.start < h.start || h.end < ask.start) return null
  if ((ask.start - h.start) % ask.step !== 0) return null
  const want = h.end - overlapOf(ask.start, ask.end, ask.step)
  if (want <= ask.start) return null
  return ask.start + Math.floor((want - ask.start) / ask.step) * ask.step
}

const pointsOf = (start: number, end: number, step: number) => Math.floor((end - start) / step) + 1

function remember(key: string, h: Held): void {
  const old = held.get(key)
  if (old) heldPoints -= old.points
  held.delete(key)
  // one read bigger than everything held may keep is not held, and the bound holds for a single read too
  if (h.points > HELD_POINTS_MAX) return
  held.set(key, h)
  heldPoints += h.points
  for (const [k, v] of held) {
    if (heldPoints <= HELD_POINTS_MAX || k === key) break
    held.delete(k)
    heldPoints -= v.points
  }
}

function forget(key: string): void {
  const old = held.get(key)
  if (old) heldPoints -= old.points
  held.delete(key)
}

/** The held series with the tail put onto them: the held points before `from` (and from the range's start), the tail's from `from` on. */
function merged(h: Held, tail: NonNullable<RangeAnswer['results']>, ask: RangeAsk, from: number): HeldSeries[] {
  const out = new Map<string, HeldSeries>()
  for (const s of h.series) {
    const points = s.points.filter((p) => p.t >= ask.start && p.t < from)
    if (points.length > 0) out.set(labelsKey(s.metric), { metric: s.metric, points })
  }
  for (const s of tail) {
    const metric = s.metric ?? {}
    const key = labelsKey(metric)
    const have = out.get(key) ?? { metric, points: [] }
    have.points = have.points.concat((s.points ?? []).filter((p) => p.t >= from && p.t <= ask.end))
    if (have.points.length > 0) out.set(key, have)
  }
  // in the order of the series' labels, as the store answers a whole read
  return [...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, s]) => s)
}

/**
 * One range read, through what is held: `read(from)` asks the store for [from, ask.end] at ask.step. A whole read when
 * nothing usable is held; otherwise the tail only, merged with the held range. A read the store cut at its series cap
 * (more > 0), or whose merge would pass the series a panel draws, is not held, and the next one is whole again.
 */
export async function readRangeIncrementally(ask: RangeAsk, read: (from: number) => Promise<RangeAnswer>): Promise<IncrementalRead> {
  const key = heldKey(ask)
  const whole = pointsOf(ask.start, ask.end, ask.step)
  const alone = dependsOnRange(ask.expr)
  const h = alone ? undefined : held.get(key)
  const from = tailStart(h, ask)
  if (h && from !== null) {
    const tail = await read(from)
    // a tail answered to other namespaces than the held series were is not put onto them
    if (tail.available && !tail.more && scopeOf(tail.namespaces) === h.scope) {
      const series = merged(h, tail.results ?? [], ask, from)
      if (series.length <= HELD_SERIES_MAX) {
        // the held part's warnings stay while any of its values are in range; the tail's cover the tail
        // the tail's first: the list is cut at WARNED_MAX and the newest word is the one a person has not seen
        const warned = [
          ...heldSaid(tail, from, ask.end + 1),
          ...h.warned.map((w) => ({ ...w, to: Math.min(w.to, from) })).filter((w) => w.to > ask.start && w.to > w.from),
        ]
        remember(key, { start: ask.start, end: ask.end, series, points: series.reduce((n, s) => n + s.points.length, 0), scope: h.scope, warned })
        return { answer: { available: true, results: series.map((s) => ({ metric: s.metric, points: s.points })), more: 0, ...saidOf(warned), ...(tail.namespaces ? { namespaces: tail.namespaces } : {}), ...(tail.outOfScope ? { outOfScope: tail.outOfScope } : {}) }, wholePoints: whole, askedPoints: pointsOf(from, ask.end, ask.step), incremental: true }
      }
    }
    // a tail that cannot be put onto what is held: forget it and read the whole range
    forget(key)
  }
  const answer = await read(ask.start)
  const results = answer.results ?? []
  if (!alone && answer.available && !answer.more && results.length <= HELD_SERIES_MAX) {
    const series = results.map((s) => ({ metric: s.metric ?? {}, points: s.points ?? [] }))
    remember(key, { start: ask.start, end: ask.end, series, points: series.reduce((n, s) => n + s.points.length, 0), scope: scopeOf(answer.namespaces), warned: heldSaid(answer, ask.start, ask.end + 1) })
  } else {
    forget(key)
  }
  return { answer, wholePoints: whole, askedPoints: whole, incremental: false }
}

/** How many points are held (the tests and the measurement). */
export const heldPointCount = (): number => heldPoints
