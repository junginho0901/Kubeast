import { describe, expect, it } from 'vitest'

// Random chains of transformations (fixed seeds) against numbers worked out apart from the series as read: a series
// keeps its values and its holes whatever the steps do to the table, and a made column holds the value the calculation
// gives from the series.

import { joinRows, withGaps } from './gaps'
import { alignFrames, type Frame } from './queries'
import { runTransforms } from './transforms'
import { calc } from './transforms/reducers'
import { framesToTables, tablesToFrames } from './transforms/types'

// mulberry32: the same chains on every run
function random(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Value = number | null
interface Src { name: string; times: number[]; values: number[]; gap: number }
interface World { name: string; step: boolean; steps: number[]; holes: number }
const worlds: World[] = [
  { name: 'steps', step: true, steps: [15, 30, 40, 60, 90], holes: 0.2 },
  { name: 'steps far apart', step: true, steps: [15, 60, 600], holes: 0.1 },
  // a TraceQL metrics answer: the frames carry no step
  { name: 'no step', step: false, steps: [15, 30, 60], holes: 0 },
]

function sources(r: () => number, w: World): Src[] {
  return Array.from({ length: 2 + Math.floor(r() * 2) }, (_, i) => {
    const gap = w.steps[Math.floor(r() * w.steps.length)]
    const length = Math.max(3, Math.floor(900 / gap) + 1)
    let hole = 0
    const at = Array.from({ length }, (_, k) => k).filter((k) => {
      if (k < 2 || k === length - 1 || !w.holes) return true
      if (hole > 0) { hole--; return false }
      if (r() < w.holes / 4) { hole = Math.floor(r() * 12); return false }
      return true
    })
    return { name: `s${i}`, times: at.map((k) => 7200 + k * gap), values: at.map(() => 1 + Math.floor(r() * 200)), gap }
  })
}
// each series has a label that names it and one they all share
const framesOf = (src: Src[], w: World): Frame[] => src.map((s, i) => ({ refId: 'ABC'[i], name: s.name, labels: { id: s.name, job: 'j' }, times: s.times, values: s.values, ...(w.step ? { step: s.gap } : {}) }))
const toFields: Step = { id: 'labelsToFields', options: { valueLabel: 'id' } }

// the value of a series at a moment: its sample, else the line to the next one, else the last for less than a step
function at(s: Src, t: number): Value {
  let a = -1
  while (a + 1 < s.times.length && s.times[a + 1] <= t) a++
  if (a < 0) return null
  const v = s.values[a]
  if (s.times[a] === t) return v
  const b = a + 1
  if (b < s.times.length && s.times[b] - s.times[a] <= 1.5 * s.gap) return v + ((s.values[b] - v) * (t - s.times[a])) / (s.times[b] - s.times[a])
  return t - s.times[a] < s.gap ? v : null
}
const sample = (s: Src, t: number): Value => s.values[s.times.indexOf(t)] ?? null

type Step = { id: string; options: Record<string, unknown> }
// a made column: what a later sum reads of it at a moment, what its own cell holds, and the moments it has a point at
interface Made { name: string; read: (t: number) => Value; cell: (t: number) => Value; times: () => number[] }
// how a series is read at a moment: between its samples on a time axis, its own samples only in rows with a label each
type Read = (s: Src, t: number) => Value
const calculate = (options: Record<string, unknown>): Step => ({ id: 'calculateField', options })
// a column made down one series: a series of its own, on that series' samples only
const down = (s: Src, values: number[], read: Read): Omit<Made, 'name'> => {
  const made = { ...s, values }
  return { read: (t) => read(made, t), cell: (t) => sample(made, t), times: () => s.times }
}
// a column made across columns has a point where one of them has a sample and the calculation gives a value
const across = (cell: (t: number) => Value, reads: (() => number[])[]): Omit<Made, 'name'> => ({
  read: cell,
  cell,
  times: () => [...new Set(reads.flatMap((times) => times()))].sort((a, b) => a - b).filter((t) => cell(t) !== null),
})
const running = (v: number[]) => v.map((_, i) => v.slice(0, i + 1).reduce((a, b) => a + b, 0))
const moving = (v: number[]) => v.map((_, i) => { const w = v.slice(Math.max(0, i - 2), i + 1); return w.reduce((a, b) => a + b, 0) / w.length })
const both = (s: Src[], t: number, f: (a: number, b: number) => number, one: boolean, read: Read): Value => {
  const a = read(s[0], t)
  const b = read(s[1], t)
  if (a !== null && b !== null) return f(a, b)
  return one ? a ?? b : null
}

type Link = { id: string; steps: Step[]; made?: Made }
const REORDERS = ['merge', 'sortDown', 'sortValue', 'labels, merge']
function step(r: () => number, src: Src[], k: number, before: string[], read: Read): Link {
  const i = Math.floor(r() * src.length)
  const pick = `s${i}`
  const name = `m${k}`
  const s = src[i]
  const ordered = !before.some((id) => REORDERS.includes(id))
  const two = src.slice(0, 2).map((x) => () => x.times)
  const list: (Omit<Link, 'steps'> & { step?: Step; steps?: Step[] })[] = [
    { id: 'join', step: { id: 'joinByField', options: { byField: 'Time', mode: 'outer' } } },
    // wide takes time series only: no table with a label column
    ...(before.some((id) => id.startsWith('labels')) ? [] : [{ id: 'wide', step: { id: 'prepareTimeSeries', options: { format: 'wide' } } }]),
    { id: 'merge', step: { id: 'merge', options: {} } },
    // the labels become columns and the tables are put together, once: a second time would find no labels
    ...(before.some((id) => id.startsWith('labels'))
      ? []
      : [
        { id: 'labels, merge', steps: [toFields, { id: 'merge', options: {} }] },
        { id: 'labels, join', steps: [toFields, { id: 'joinByField', options: { byField: 'Time', mode: 'outer' } }] },
      ]),
    // puts the columns side by side by row number
    { id: 'concat', step: { id: 'concatenate', options: {} } },
    { id: 'organize', step: { id: 'organize', options: { indexByName: { s1: 0, s0: 2 } } } },
    { id: 'rename', step: { id: 'renameByRegex', options: { regex: '/(.*)/', renamePattern: '$1' } } },
    { id: 'names', step: { id: 'filterFieldsByName', options: { include: { pattern: '/.*/' } } } },
    { id: 'sortUp', step: { id: 'sortBy', options: { sort: [{ field: 'Time' }] } } },
    { id: 'sortDown', step: { id: 'sortBy', options: { sort: [{ field: 'Time', desc: true }] } } },
    { id: 'sortValue', step: { id: 'sortBy', options: { sort: [{ field: pick }] } } },
    { id: 'convert', step: { id: 'convertFieldType', options: { conversions: [{ targetField: pick, destinationType: 'number' }] } } },
    { id: 'limit', step: { id: 'limit', options: { limitField: 100000 } } },
    { id: 'keepAll', step: { id: 'filterByValue', options: { type: 'include', match: 'any', filters: [{ fieldName: 'Time', config: { id: 'greater', options: { value: 0 } } }] } } },
    { id: 'partition', step: { id: 'partitionByValues', options: { fields: [] } } },
    // a window of one value changes nothing
    { id: 'smooth', step: { id: 'smoothing', options: { windowSize: 1 } } },
    { id: 'abs', step: calculate({ mode: 'unary', unary: { fieldName: pick, operator: 'abs' }, alias: name }), made: { name, ...down(s, s.values, read) } },
    { id: 'double', step: calculate({ mode: 'binary', binary: { left: pick, operator: '*', right: { fixed: '2' } }, alias: name }), made: { name, ...down(s, s.values.map((v) => v * 2), read) } },
    { id: 'sum', step: calculate({ mode: 'reduceRow', reduce: { reducer: 'sum', include: ['s0', 's1'] }, alias: name }), made: { name, ...across((t) => both(src, t, (a, b) => a + b, true, read), two) } },
    { id: 'max', step: calculate({ mode: 'reduceRow', reduce: { reducer: 'max', include: ['s0', 's1'] }, alias: name }), made: { name, ...across((t) => both(src, t, Math.max, true, read), two) } },
    { id: 'minus', step: calculate({ mode: 'binary', binary: { left: 's0', operator: '-', right: 's1' }, alias: name }), made: { name, ...across((t) => both(src, t, (a, b) => a - b, false, read), two) } },
    // down the rows, so only while they are in time order
    ...(ordered
      ? [
        { id: 'running', step: calculate({ mode: 'cumulativeFunctions', cumulative: { field: pick, reducer: 'sum' }, alias: name }), made: { name, ...down(s, running(s.values), read) } },
        { id: 'moving', step: calculate({ mode: 'windowFunctions', window: { field: pick, reducer: 'mean', windowSize: 3, windowAlignment: 'trailing' }, alias: name }), made: { name, ...down(s, moving(s.values), read) } },
      ]
      : []),
  ]
  const picked = list[Math.floor(r() * list.length)]
  return { id: picked.id, steps: picked.steps ?? [picked.step!], made: picked.made }
}

// what a legend reads of a column, its points in time order
const legend = (points: [number, Value][]) => {
  const values = points.filter(([, v]) => v !== null).sort((a, b) => a[0] - b[0]).map(([, v]) => v)
  return ['sum', 'count', 'mean', 'lastNotNull'].map((c) => calc(c, values))
}

// how often a drawn line starts anew
function drawnSegments(row: (Value | undefined)[]) {
  let count = 0
  let drawing = false
  for (const v of row) {
    if (v === null) drawing = false
    else if (v !== undefined) {
      if (!drawing) count++
      drawing = true
    }
  }
  return count
}
const segments = (s: Src) => s.times.filter((t, i) => i === 0 || t - s.times[i - 1] > 1.5 * s.gap).length
const close = (a: unknown, b: unknown) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 : a === b)

describe('random chains of transformations', () => {
  it.each(worlds)('keep every series and give every made column its value: $name', (w) => {
    const wrong: unknown[] = []
    let ran = 0
    for (let seed = 1; seed <= 400; seed++) {
      const r = random(seed)
      const src = sources(r, w)
      const chain: Link[] = []
      const tables = framesToTables(framesOf(src, w))
      const stepsOf = () => chain.flatMap((c) => c.steps)
      // tables merged with a label column in each have a row a series: no series has a value between two rows
      let rowsByLabel = false
      const read: Read = (s, t) => (rowsByLabel ? sample(s, t) : at(s, t))
      const length = 1 + Math.floor(r() * 4)
      for (let k = 0; k < length; k++) {
        const link = step(r, src, k, chain.map((c) => c.id), read)
        if (link.id === 'labels, merge' && runTransforms(tables, stepsOf()).tables.length > 1) rowsByLabel = true
        chain.push(link)
      }
      // half of them end in a sum of every column there is
      if (r() < 0.5) {
        const made = chain.flatMap((c) => (c.made ? [c.made] : []))
        const reads = [...src.map((s) => (t: number) => read(s, t)), ...made.map((m) => m.read)]
        const sum = (t: number) => { const v = reads.map((f) => f(t)).filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) : null }
        const times = [...src.map((s) => () => s.times), ...made.map((m) => m.times)]
        chain.push({ id: 'sumAll', steps: [calculate({ mode: 'reduceRow', reduce: { reducer: 'sum', include: [...src.map((s) => s.name), ...made.map((m) => m.name)] }, alias: 'All' })], made: { name: 'All', ...across(sum, times) } })
      }
      const label = `seed ${seed}: ${chain.map((c) => c.id).join(' > ')}`
      const run = runTransforms(tables, stepsOf())
      if (run.notRun.length) { wrong.push([label, 'not run', run.notRun]); continue }
      ran++
      const frames = tablesToFrames(run.tables)
      const drawn = withGaps(frames)
      const aligned = alignFrames(drawn)
      const rows = joinRows(aligned.times, aligned.series, drawn, drawn.map(() => false)) as (Value | undefined)[][]
      // concatenate pastes the tables by row number under the first one's times: of several tables a series keeps its
      // values, not its moments, so only its values are compared
      const pasted = chain.findIndex((c) => c.id === 'concat')
      const byRow = pasted >= 0 && runTransforms(tables, chain.slice(0, pasted).flatMap((c) => c.steps)).tables.length > 1
      for (const s of src) {
        const k = frames.findIndex((f) => f.name === s.name)
        if (k < 0) { wrong.push([label, 'gone', s.name]); continue }
        for (const c of ['sum', 'count', 'min', 'max']) if (!close(calc(c, frames[k].values), calc(c, s.values))) wrong.push([label, c, s.name])
        if (byRow) continue
        const lost = aligned.times.some((t, u) => (s.times.includes(t) ? rows[k][u] !== sample(s, t) : typeof rows[k][u] === 'number'))
        if (lost) wrong.push([label, 'points', s.name])
        // without a step, or between rows with a label each, the empty rows stay as empty values: points, not a line
        if (w.step && !rowsByLabel && drawnSegments(rows[k]) !== segments(s)) wrong.push([label, 'breaks', s.name, segments(s), drawnSegments(rows[k])])
      }
      // what the Reduce transformation gives of the tables is what a legend reads of the frames
      const reduced = runTransforms(run.tables, [{ id: 'reduce', options: { reducers: ['sum', 'count', 'mean'] } }]).tables[0]
      for (const m of byRow ? [] : chain.flatMap((c) => (c.made ? [c.made] : []))) {
        const frame = frames.find((f) => f.name === m.name)
        if (!frame) { wrong.push([label, 'gone', m.name]); continue }
        const i = frame.times.findIndex((t, at) => !close(frame.values[at], m.cell(t)))
        if (i >= 0) wrong.push([label, m.name, frame.times[i], 'want', m.cell(frame.times[i]), 'got', frame.values[i]])
        const row = reduced.fields[0].values.indexOf(m.name)
        const table = ['Total', 'Count', 'Mean'].map((n) => reduced.fields.find((f) => f.name === n)!.values[row])
        const got = legend(frame.times.map((t, u) => [t, frame.values[u]]))
        const want = legend(m.times().map((t) => [t, m.cell(t)]))
        if (got.some((v, u) => !close(v, want[u]))) wrong.push([label, m.name, 'legend', 'want', want, 'got', got])
        if (table.some((v, u) => !close(v, want[u]))) wrong.push([label, m.name, 'reduce', 'want', want, 'got', table])
      }
    }
    expect(wrong.slice(0, 5)).toEqual([])
    expect(ran).toBe(400)
  })

  it.each(worlds.filter((w) => w.step))('give a reduce, a group by time and an inner join the series\' own numbers: $name', (w) => {
    for (let seed = 1; seed <= 100; seed++) {
      const src = sources(random(seed), w)
      const tables = framesToTables(framesOf(src, w))
      const join = { id: 'joinByField', options: {} }
      const reduced = runTransforms(tables, [join, { id: 'reduce', options: { reducers: ['sum', 'min', 'max'] } }]).tables[0]
      const grouped = runTransforms(tables, [join, { id: 'groupBy', options: { fields: { Time: { operation: 'groupby' }, ...Object.fromEntries(src.map((s) => [s.name, { operation: 'aggregate', aggregations: ['sum'] }])) } } }]).tables[0]
      const inner = tablesToFrames(runTransforms(tables, [{ id: 'joinByField', options: { byField: 'Time', mode: 'inner' } }]).tables)
      const common = src[0].times.filter((t) => src.every((s) => s.times.includes(t)))
      src.forEach((s, i) => {
        const own = (name: string) => reduced.fields.find((f) => f.name === name)!.values[i]
        expect([own('Total'), own('Min'), own('Max')], `seed ${seed} reduce ${s.name}`).toEqual([calc('sum', s.values), Math.min(...s.values), Math.max(...s.values)])
        expect(calc('sum', grouped.fields.find((f) => f.name === `${s.name} (sum)`)!.values), `seed ${seed} group ${s.name}`).toBe(calc('sum', s.values))
        expect(inner[i].values, `seed ${seed} inner ${s.name}`).toEqual(common.map((t) => sample(s, t)))
      })
    }
  })
})
