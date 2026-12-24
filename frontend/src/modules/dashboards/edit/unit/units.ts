// The units a panel can write a value in, by category, and the unit a metric's name and operations suggest. The ids are
// Grafana's, as format.ts writes them; a unit listed here is one format.ts knows (units.test.ts holds the two equal).

import { formatValue, formattedText } from '../../format'

export type UnitCategory = 'misc' | 'time' | 'data' | 'dataRate' | 'throughput' | 'other'

export interface UnitInfo {
  id: string
  label: string
  category: UnitCategory
  // a value the unit's example is written from
  sample: number
}

export const UNIT_CATEGORIES: readonly UnitCategory[] = ['misc', 'time', 'data', 'dataRate', 'throughput', 'other']

export const UNITS: readonly UnitInfo[] = [
  { id: 'none', label: 'none', category: 'misc', sample: 1234.5 },
  { id: 'short', label: 'short', category: 'misc', sample: 1_500_000 },
  { id: 'percent', label: 'percent (0-100)', category: 'misc', sample: 42 },
  { id: 'percentunit', label: 'percent (0.0-1.0)', category: 'misc', sample: 0.42 },
  { id: 'ns', label: 'nanoseconds (ns)', category: 'time', sample: 1_500_000 },
  { id: 'µs', label: 'microseconds (µs)', category: 'time', sample: 1500 },
  { id: 'ms', label: 'milliseconds (ms)', category: 'time', sample: 1500 },
  { id: 's', label: 'seconds (s)', category: 'time', sample: 90 },
  { id: 'm', label: 'minutes (m)', category: 'time', sample: 90 },
  { id: 'h', label: 'hours (h)', category: 'time', sample: 30 },
  { id: 'd', label: 'days (d)', category: 'time', sample: 10 },
  { id: 'bytes', label: 'bytes (IEC)', category: 'data', sample: 1_572_864 },
  { id: 'decbytes', label: 'bytes (SI)', category: 'data', sample: 1_500_000 },
  { id: 'kbytes', label: 'kilobytes (IEC)', category: 'data', sample: 1536 },
  { id: 'mbytes', label: 'megabytes (IEC)', category: 'data', sample: 1536 },
  { id: 'bits', label: 'bits (IEC)', category: 'data', sample: 1_572_864 },
  { id: 'decbits', label: 'bits (SI)', category: 'data', sample: 1_500_000 },
  { id: 'binBps', label: 'bytes/sec (IEC)', category: 'dataRate', sample: 1_572_864 },
  { id: 'Bps', label: 'bytes/sec (SI)', category: 'dataRate', sample: 1_500_000 },
  { id: 'binbps', label: 'bits/sec (IEC)', category: 'dataRate', sample: 1_572_864 },
  { id: 'bps', label: 'bits/sec (SI)', category: 'dataRate', sample: 1_500_000 },
  { id: 'reqps', label: 'requests/sec (rps)', category: 'throughput', sample: 1500 },
  { id: 'ops', label: 'operations/sec (ops)', category: 'throughput', sample: 1500 },
  { id: 'rps', label: 'reads/sec (rps)', category: 'throughput', sample: 1500 },
  { id: 'wps', label: 'writes/sec (wps)', category: 'throughput', sample: 1500 },
  { id: 'iops', label: 'I/O ops/sec (iops)', category: 'throughput', sample: 1500 },
  { id: 'cps', label: 'counts/sec (cps)', category: 'throughput', sample: 1500 },
  { id: 'pps', label: 'packets/sec (pps)', category: 'throughput', sample: 1500 },
  { id: 'eps', label: 'events/sec (eps)', category: 'throughput', sample: 1500 },
  { id: 'locale', label: 'locale (1,234.5)', category: 'misc', sample: 1234567.891 },
  { id: 'hertz', label: 'hertz (Hz)', category: 'other', sample: 2_400_000_000 },
  { id: 'celsius', label: 'celsius (°C)', category: 'other', sample: 36.6 },
]

const BY_ID = new Map(UNITS.map((u) => [u.id, u]))

export const unitInfo = (id: string): UnitInfo | undefined => BY_ID.get(id)

/** A value of the unit as a panel writes it, the example beside its name in the list. */
export function unitExample(u: UnitInfo): string {
  return formattedText(formatValue(u.sample, u.id))
}

/** The units whose id or name holds the words typed (any case), in the list's order. */
export function searchUnits(query: string, units: readonly UnitInfo[] = UNITS): UnitInfo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return units.slice()
  return units.filter((u) => {
    const hay = `${u.id} ${u.label}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/** The units of a category, or of every one grouped, empty categories left out. */
export function groupedUnits(units: readonly UnitInfo[]): { category: UnitCategory; units: UnitInfo[] }[] {
  return UNIT_CATEGORIES.map((category) => ({ category, units: units.filter((u) => u.category === category) })).filter((g) => g.units.length > 0)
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
