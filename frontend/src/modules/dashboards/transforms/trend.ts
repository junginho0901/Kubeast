// Trendline and time-series-to-table, written from their public descriptions:
//  - trendline: a table of evenly spaced x values between the smallest and the largest x, with the y a least squares line
//    or polynomial predicts there, appended after the input tables;
//  - time series to table: a row for each series with its labels and a trend cell holding the series and one reduced value.

import { calc } from './reducers'
import type { Op } from './shape'
import { fieldName, isNumber, noPoints, type Field, type Table } from './types'

// ---- least squares ----

/** Solves the square system a·x = b by elimination with row pivoting; null where it is singular. */
function solveLinear(a: number[][], b: number[]): number[] | null {
  const n = b.length
  const rows = a.map((r, i) => [...r, b[i]])
  for (let col = 0; col < n; col++) {
    const pivot = rows.reduce((best, r, i) => (i >= col && Math.abs(r[col]) > Math.abs(rows[best][col]) ? i : best), col)
    if (Math.abs(rows[pivot][col]) < 1e-14) return null
    ;[rows[col], rows[pivot]] = [rows[pivot], rows[col]]
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const factor = rows[r][col] / rows[col][col]
      for (let c = col; c <= n; c++) rows[r][c] -= factor * rows[col][c]
    }
  }
  return rows.map((r, i) => r[n] / r[i])
}

/**
 * The polynomial of the given degree that minimises the squared error over the points (the normal equations of the
 * Vandermonde system), as a function. x is centred and scaled inside, which changes the conditioning and not the fit.
 */
export function fitPolynomial(xs: number[], ys: number[], degree: number): ((x: number) => number) | null {
  if (xs.length <= degree) return null
  const lo = Math.min(...xs)
  const hi = Math.max(...xs)
  const centre = (lo + hi) / 2
  const scale = (hi - lo) / 2 || 1
  const t = xs.map((x) => (x - centre) / scale)
  const power = (k: number) => t.reduce((s, v) => s + v ** k, 0)
  const gram = Array.from({ length: degree + 1 }, (_, i) => Array.from({ length: degree + 1 }, (_, j) => power(i + j)))
  const moment = Array.from({ length: degree + 1 }, (_, i) => t.reduce((s, v, k) => s + v ** i * ys[k], 0))
  const coefficients = solveLinear(gram, moment)
  if (!coefficients) return null
  return (x) => {
    const u = (x - centre) / scale
    return coefficients.reduce((s, c, i) => s + c * u ** i, 0)
  }
}

const ORDINALS = ['', '', 'Quadratic', 'Cubic', 'Quartic', 'Quintic', 'Sextic', 'Septic', 'Octic', 'Nonic', 'Decic']

export const regression: Op = (tables, o) => {
  const polynomial = o.modelType === 'polynomial'
  const degree = polynomial ? (typeof o.degree === 'number' ? Math.trunc(o.degree) : 2) : 1
  const points = typeof o.predictionCount === 'number' && o.predictionCount >= 2 ? Math.trunc(o.predictionCount) : 100
  const xName = typeof o.xFieldName === 'string' ? o.xFieldName : ''
  const yName = typeof o.yFieldName === 'string' ? o.yFieldName : ''
  if (!xName || !yName || degree < 1 || degree > 10) return tables

  const source = tables.find((t) => t.fields.some((f) => fieldName(f) === yName))
  const y = source?.fields.find((f) => fieldName(f) === yName)
  const x = source?.fields.find((f) => fieldName(f) === xName)
  if (!source || !x || !y) return tables

  const xs = x.values.map(Number).filter((v) => Number.isFinite(v))
  if (xs.length === 0) return tables
  const xLow = Math.min(...xs)
  const xHigh = Math.max(...xs)
  // a time axis counts from its first instant, so the fit is made on small numbers
  const origin = x.type === 'time' ? xLow : 0
  const grid = Array.from({ length: points }, (_, i) => (i === points - 1 ? xHigh : xLow + (i * (xHigh - xLow)) / (points - 1)))

  const skip = noPoints(y)
  const pairs = x.values.flatMap((xv, i) => (!skip.has(i) && isNumber(y.values[i]) && Number.isFinite(Number(xv)) ? [[Number(xv) - origin, y.values[i] as number] as const] : []))
  const predict = fitPolynomial(pairs.map((p) => p[0]), pairs.map((p) => p[1]), degree)
  if (!predict) return tables

  const label = polynomial ? `${ORDINALS[degree]} polynomial regression` : 'Linear regression'
  const yLabel = fieldName(y)
  return [
    ...tables,
    {
      name: label,
      fields: [
        { name: x.name, type: x.type, values: grid },
        { name: `${yLabel} predicted`, displayName: yLabel === 'Value' ? label : `${label} ${yLabel}`, type: y.type, values: grid.map((g) => predict(g - origin)) },
      ],
    },
  ]
}

// ---- time series to table ----

interface SeriesRow {
  labels: Record<string, string>
  cell: { times: unknown[]; values: unknown[]; value: number | boolean | null; length: number }
}

export const timeSeriesTable: Op = (tables, o) => {
  const out: Table[] = []
  const refIds = [...new Set(tables.flatMap((t) => (t.refId === undefined ? [] : [t.refId])))]
  for (const refId of refIds) {
    const settings = (o[refId] && typeof o[refId] === 'object' ? o[refId] : {}) as { stat?: string; timeField?: string }
    const rows: SeriesRow[] = []
    for (const t of tables.filter((x) => x.refId === refId)) {
      const hasTime = t.fields.some((f) => f.type === 'time')
      const numbers = t.fields.filter((f) => f.type === 'number')
      if (!hasTime || numbers.length === 0) {
        out.push(t)
        continue
      }
      const time = settings.timeField ? t.fields.find((f) => f.name === settings.timeField) : t.fields.find((f) => f.type === 'time')
      for (const f of numbers) {
        // the points of the series: the rows other series added to the table are none of its trend
        const skip = noPoints(f)
        const values = f.values.filter((_, i) => !skip.has(i))
        rows.push({
          labels: f.labels ?? {},
          cell: { times: (time?.values ?? []).filter((_, i) => !skip.has(i)), values, value: calc(settings.stat ?? 'lastNotNull', values) as number | boolean | null, length: values.length },
        })
      }
    }
    const labelNames = [...new Set(rows.flatMap((r) => Object.keys(r.labels)))]
    const fields: Field[] = [
      ...labelNames.map((k) => ({ name: k, type: 'string' as const, values: rows.map((r) => r.labels[k] ?? '') })),
      ...(rows.length > 0 ? [{ name: `Trend #${refId}`, type: 'other' as const, values: rows.map((r) => r.cell) }] : []),
    ]
    if (fields.length > 0) out.push({ refId, fields })
  }
  return out
}
