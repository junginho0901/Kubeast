// The calculations a transformation reduces a column with (Grafana's field reducers: id and the name its column shows).

import { isNumber } from './types'

const NAMES: Record<string, string> = {
  lastNotNull: 'Last *', last: 'Last', firstNotNull: 'First *', first: 'First', min: 'Min', max: 'Max', mean: 'Mean',
  median: 'Median', variance: 'Variance', stdDev: 'StdDev', sum: 'Total', count: 'Count', countAll: 'Count all',
  range: 'Range', delta: 'Delta', step: 'Step', diff: 'Difference', logmin: 'Min (above zero)', allIsZero: 'All Zeros',
  allIsNull: 'All Nulls', changeCount: 'Change Count', distinctCount: 'Distinct Count', diffperc: 'Difference percent',
}

const PERCENTILE = /^p([1-9]|[1-9][0-9])$/

export const isReducer = (id: string): boolean => id in NAMES || PERCENTILE.test(id)
// The column name of p1..p99 is the English ordinal and a percent sign: "1st %", "2nd %", "11th %", "95th %"
const nth = (n: number): string => {
  if (n % 100 >= 11 && n % 100 <= 13) return 'th'
  return ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'
}
export const reducerName = (id: string): string => NAMES[id] ?? (PERCENTILE.test(id) ? `${id.slice(1)}${nth(Number(id.slice(1)))} %` : id)

/** Every reducer id a transformation takes. */
export const REDUCER_IDS: string[] = [...Object.keys(NAMES), ...Array.from({ length: 99 }, (_, i) => `p${i + 1}`)]

// Grafana's rule: the sorted value at the rounded index (n - 1) * p, no interpolation
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN
  return sorted[Math.round((sorted.length - 1) * (p / 100))]
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

/** The reducers that pick one of the column's own values: it stays what it was (a number, a text, true or false). */
export const keepsType = (id: string): boolean => id === 'first' || id === 'last' || id === 'firstNotNull' || id === 'lastNotNull'

type Cell = number | string | boolean
// a value a column holds: a text or a boolean as it is, a number that is one
const isCell = (v: unknown): v is Cell => typeof v === 'string' || typeof v === 'boolean' || isNumber(v)

/** A column reduced to one value; null where there is none. allIsZero and allIsNull are booleans; first and last keep a text. */
export function calc(id: string, values: unknown[]): number | string | boolean | null {
  const real = values.filter(isNumber)
  const nums = real.length
  const p = PERCENTILE.exec(id)
  if (p) return nums ? percentile([...real].sort((a, b) => a - b), Number(p[1])) : null
  if (keepsType(id)) {
    const own = id === 'first' || id === 'last' ? values : values.filter(isCell)
    const v = own[id === 'first' || id === 'firstNotNull' ? 0 : own.length - 1]
    return isCell(v) ? v : null
  }
  switch (id) {
    case 'min': return nums ? real.reduce((a, b) => Math.min(a, b)) : null
    case 'max': return nums ? real.reduce((a, b) => Math.max(a, b)) : null
    case 'sum': return nums ? real.reduce((a, b) => a + b, 0) : null
    case 'mean': return nums ? real.reduce((a, b) => a + b, 0) / nums : null
    case 'median': return nums ? median([...real].sort((a, b) => a - b)) : null
    case 'variance':
    case 'stdDev': {
      if (!nums) return null
      const mean = real.reduce((a, b) => a + b, 0) / nums
      const variance = real.reduce((a, b) => a + (b - mean) ** 2, 0) / nums
      return id === 'variance' ? variance : Math.sqrt(variance)
    }
    // every value that is there, a text too
    case 'count': return values.filter((v) => v !== null && v !== undefined && !Number.isNaN(v)).length
    case 'countAll': return values.length
    case 'range': return nums ? real.reduce((a, b) => Math.max(a, b)) - real.reduce((a, b) => Math.min(a, b)) : null
    case 'diff': return nums ? real[nums - 1] - real[0] : null
    case 'diffperc': return nums && real[0] !== 0 ? ((real[nums - 1] - real[0]) / real[0]) * 100 : null
    case 'delta': {
      if (!nums) return null
      // what a counter gained: a fall is a restart from 0, so the value after it is all new (Grafana does not count it)
      let total = 0
      for (let i = 1; i < nums; i++) {
        const step = real[i] - real[i - 1]
        total += step < 0 ? Math.max(0, real[i]) : step
      }
      return total
    }
    case 'step': {
      if (nums < 2) return null
      let min = Infinity
      for (let i = 1; i < nums; i++) min = Math.min(min, real[i] - real[i - 1])
      return min
    }
    case 'logmin': {
      const above = real.filter((v) => v > 0)
      return above.length ? above.reduce((a, b) => Math.min(a, b)) : null
    }
    case 'allIsZero': return values.length > 0 && values.every((v) => v === 0)
    case 'allIsNull': return values.every((v) => v === null || v === undefined)
    case 'changeCount': {
      let n = 0
      for (let i = 1; i < values.length; i++) if (values[i] !== values[i - 1]) n++
      return n
    }
    case 'distinctCount': return new Set(values).size
    default: return null
  }
}
