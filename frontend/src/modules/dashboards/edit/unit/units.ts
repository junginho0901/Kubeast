// The units a panel can write a value in, by group (the rows of utils/units.json), and the unit a metric's name and
// operations suggest.

import { formatValue, isDateUnit, UNIT_ROWS } from '@/utils/valueFormat'

import { formattedText } from '../../format'

// Grafana's group of the unit
export type UnitCategory = string

export interface UnitInfo {
  id: string
  label: string
  category: UnitCategory
  // a value the unit's example is written from
  sample: number
  // what follows or leads the number, where the unit has its own
  symbol: string
}

// what the unit writes beside a 1: the symbol a person may search by
const symbolOf = (id: string): string => {
  const one = formatValue(1, id)
  return (one.suffix ?? one.prefix ?? '').trim()
}

export const UNITS: readonly UnitInfo[] = UNIT_ROWS.map((r) => ({ id: r.id, label: r.name, category: r.group, sample: r.sample, symbol: symbolOf(r.id) }))

export const UNIT_CATEGORIES: readonly UnitCategory[] = [...new Set(UNITS.map((u) => u.category))]

const BY_ID = new Map(UNITS.map((u) => [u.id, u]))

export const unitInfo = (id: string): UnitInfo | undefined => BY_ID.get(id)

/** A value of the unit as a panel writes it, the example beside its name in the list. */
export function unitExample(u: UnitInfo): string {
  // a time from now is shown an hour after its sample
  return formattedText(formatValue(u.sample, u.id, undefined, { nowMs: u.sample + 3_600_000 }))
}

/** The units whose id, name, symbol or group holds the words typed (any case): the ones typed exactly first, then in the list's order. */
export function searchUnits(query: string, units: readonly UnitInfo[] = UNITS): UnitInfo[] {
  const typed = query.trim()
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return units.slice()
  const rank = (u: UnitInfo): number => {
    const own = [u.id, u.label, u.symbol]
    if (own.includes(typed)) return 0
    return own.some((o) => o.toLowerCase() === typed.toLowerCase()) ? 1 : 2
  }
  return units
    .filter((u) => {
      const hay = `${u.id} ${u.label} ${u.symbol} ${u.category}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
    .sort((a, b) => rank(a) - rank(b))
}

/** The units of a category, or of every one grouped, empty categories left out. */
export function groupedUnits(units: readonly UnitInfo[]): { category: UnitCategory; units: UnitInfo[] }[] {
  return UNIT_CATEGORIES.map((category) => ({ category, units: units.filter((u) => u.category === category) })).filter((g) => g.units.length > 0)
}

/** The units a dashboard's panels already write, in their defaults and overrides. */
export function unitsUsed(panels: Record<string, { fieldDefaults?: { unit?: unknown }; overrides?: ReadonlyArray<{ set?: { unit?: unknown } }> }> | undefined): string[] {
  const used = Object.values(panels ?? {}).flatMap((p) => [p.fieldDefaults?.unit, ...(p.overrides ?? []).map((o) => o.set?.unit)])
  return [...new Set(used.filter((u): u is string => typeof u === 'string' && u !== ''))]
}

export interface UnitSuggestion {
  unit: string
  // dashboards.unit.reason.<reason>
  reason: string
}

export interface UnitInput {
  metric: string
  // the type the store keeps for the metric, and the unit its metadata names (Prometheus's unit field: seconds, bytes …)
  unit?: string
  // the operations of the query, the ids only
  operations?: { id: string; params?: string[] }[]
}

const METADATA_UNITS: Record<string, string> = {
  seconds: 's', second: 's', milliseconds: 'ms', microseconds: 'µs', nanoseconds: 'ns', minutes: 'm', hours: 'h', days: 'd',
  bytes: 'bytes', kilobytes: 'kbytes', megabytes: 'mbytes', bits: 'bits',
  ratio: 'percentunit', percent: 'percent', celsius: 'celsius', hertz: 'hertz',
}
const RATE_OPS = new Set(['rate', 'irate'])
const COUNT_OPS = new Set(['count', 'group', 'count_over_time', 'resets', 'changes'])

/** The unit a panel of this query would most likely want: from the store's metadata, else from the metric's name. */
export function suggestUnit(input: UnitInput): UnitSuggestion | null {
  const name = input.metric.replace(/_bucket$/, '')
  const ops = input.operations ?? []
  const ids = ops.map((o) => o.id)
  const rated = ids.some((id) => RATE_OPS.has(id))
  const increased = ids.includes('increase')
  if (ids.some((id) => COUNT_OPS.has(id))) return { unit: 'short', reason: 'count' }
  // a number multiplied by 100 is a percentage, of a ratio
  const times100 = ops.some((o) => o.id === 'scalar' && o.params?.[0] === '*' && o.params?.[1] === '100')
  const base = baseUnit(name, input.unit)
  if (times100 && base?.unit === 'percentunit') return { unit: 'percent', reason: 'ratioTimes100' }
  if (!base) {
    if (rated && /_total$/.test(name)) return { unit: 'ops', reason: 'ratePerSecond' }
    if (increased && /_total$/.test(name)) return { unit: 'short', reason: 'increase' }
    return null
  }
  if (rated && base.counterOf) return { unit: base.counterOf.perSecond, reason: base.counterOf.reasonRate }
  if (increased && base.counterOf) return { unit: base.counterOf.total, reason: base.counterOf.reasonTotal }
  if (ids.includes('histogram_quantile') && base.unit !== 'percentunit') return { unit: base.unit, reason: 'quantileOfBucket' }
  return { unit: base.unit, reason: base.reason }
}

interface Base {
  unit: string
  reason: string
  // when the name is a counter of this unit: what a rate and an increase of it are written in
  counterOf?: { perSecond: string; total: string; reasonRate: string; reasonTotal: string }
}

function baseUnit(name: string, metadata?: string): Base | null {
  const meta = metadata ? METADATA_UNITS[metadata.toLowerCase()] : undefined
  const counter = /_total$/.test(name)
  const stem = name.replace(/_total$/, '')
  if (/_bytes$/.test(stem) || meta === 'bytes') return { unit: 'bytes', reason: meta ? 'metadata' : 'nameBytes', counterOf: counter ? { perSecond: 'binBps', total: 'bytes', reasonRate: 'bytesPerSecond', reasonTotal: 'nameBytes' } : undefined }
  if (/_seconds$/.test(stem) || meta === 's') {
    // CPU seconds read as a rate are cores; anything else of seconds is a duration
    return { unit: 's', reason: meta ? 'metadata' : 'nameSeconds', counterOf: counter ? { perSecond: 'short', total: 's', reasonRate: 'secondsRateCores', reasonTotal: 'nameSeconds' } : undefined }
  }
  if (/_milliseconds$/.test(stem) || meta === 'ms') return { unit: 'ms', reason: meta ? 'metadata' : 'nameMilliseconds' }
  if (/_(ratio|utilization|utilisation)$/.test(name) || meta === 'percentunit') return { unit: 'percentunit', reason: meta ? 'metadata' : 'nameRatio' }
  if (/_percent$/.test(name) || meta === 'percent') return { unit: 'percent', reason: meta ? 'metadata' : 'namePercent' }
  if (/_celsius$/.test(name) || meta === 'celsius') return { unit: 'celsius', reason: meta ? 'metadata' : 'nameCelsius' }
  if (/_hertz$/.test(name) || meta === 'hertz') return { unit: 'hertz', reason: meta ? 'metadata' : 'nameHertz' }
  return meta ? { unit: meta, reason: 'metadata' } : null
}

/** Whether a date unit is given what reads as seconds: a last value a date of milliseconds would put in January 1970. */
export function looksLikeSeconds(unit: string, frames: ReadonlyArray<{ values: ReadonlyArray<number | null> }>): boolean {
  if (!isDateUnit(unit)) return false
  return frames.some((f) => {
    const last = [...f.values].reverse().find((v) => v !== null)
    return typeof last === 'number' && last >= 1_000_000_000 && last < 10_000_000_000
  })
}
