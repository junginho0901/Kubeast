import { describe, expect, it } from 'vitest'

// A property of every step between an answer and the drawing: a transformation that joins, adds, renames or sorts and
// the empty values written back for holes change no series' own numbers — its sum, count, largest and smallest stay.

import { joinRows, withGaps } from './gaps'
import { frameSteps } from './gaps'
import type { Frame } from './queries'
import { runTransforms } from './transforms'
import { framesToTables, tablesToFrames } from './transforms/types'

// mulberry32: the same series on every run
function random(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function series(next: () => number, i: number): Frame {
  const step = [15, 40, 60, 90][Math.floor(next() * 4)]
  // a series may start off the others' times
  const start = 1000 + (next() < 0.3 ? Math.floor(next() * 14) : 0)
  const times: number[] = []
  for (let n = 0; n < 40; n++) if (next() > 0.25) times.push(start + n * step)
  if (times.length < 2) times.push(start + 100 * step, start + 101 * step)
  return { refId: `Q${i}`, name: `s${i}`, labels: {}, times, values: times.map(() => Math.floor(next() * 200) - 20), step }
}

const stats = (values: (number | null | undefined)[]) => {
  const real = values.filter((v): v is number => typeof v === 'number')
  return { sum: real.reduce((a, b) => a + b, 0), count: real.length, max: Math.max(...real), min: Math.min(...real) }
}

const sum = { id: 'calculateField', options: { mode: 'reduceRow', reduce: { reducer: 'sum' } } }
const chains: [string, { id: string; options: Record<string, unknown> }[]][] = [
  ['a sum across the series', [sum]],
  ['a calculation of two of them', [{ id: 'calculateField', options: { mode: 'binary', binary: { left: 's0', operator: '+', right: 's1' } } }]],
  ['a running total', [{ id: 'calculateField', options: { mode: 'cumulativeFunctions', cumulative: { field: 's0', reducer: 'sum' } } }]],
  ['an outer join', [{ id: 'joinByField', options: {} }]],
  ['a join, then a sum', [{ id: 'joinByField', options: {} }, sum]],
  ['a rename', [{ id: 'organize', options: { renameByName: { Time: 'When' } } }]],
  ['a sum, then a sort by a value', [sum, { id: 'sortBy', options: { sort: [{ field: 's0' }] } }]],
  ['a sort by a value', [{ id: 'sortBy', options: { sort: [{ field: 's0' }] } }]],
]

describe('a series keeps its own numbers', () => {
  it.each(chains)('after %s and the holes written back', (_name, chain) => {
    for (let seed = 1; seed <= 60; seed++) {
      const next = random(seed)
      const frames = Array.from({ length: 2 + Math.floor(next() * 3) }, (_, i) => series(next, i))
      const drawn = withGaps(tablesToFrames(runTransforms(framesToTables(frames), chain).tables))
      for (const f of frames) {
        const own = drawn.filter((d) => d.name === f.name)
        expect(own, `seed ${seed} ${f.name}`).toHaveLength(1)
        expect(stats(own[0].values), `seed ${seed} ${f.name}`).toEqual(stats(f.values))
      }
    }
  })

  it('on the shared time axis of the drawing, unstacked, too', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const next = random(seed)
      const frames = withGaps(Array.from({ length: 3 }, (_, i) => series(next, i)))
      const times = [...new Set(frames.flatMap((f) => f.times))].sort((a, b) => a - b)
      const rows = frames.map((f) => { const at = new Map(f.times.map((t, i) => [t, f.values[i]])); return times.map((t) => at.get(t) ?? null) })
      const joined = joinRows(times, rows, frames, frames.map(() => false))
      expect(frameSteps(frames)).toHaveLength(3)
      joined.forEach((row, k) => expect(stats(row), `seed ${seed} s${k}`).toEqual(stats(frames[k].values)))
    }
  })
})

// the value a sum reads at a moment: the sample, else the one on the line to the next, else the last for less than a step
function at(f: Frame, t: number): number | null {
  let a = -1
  f.times.forEach((x, i) => { if (x <= t) a = i })
  if (a < 0) return null
  const v = f.values[a] as number
  if (f.times[a] === t) return v
  const b = a + 1
  if (b < f.times.length && f.times[b] - f.times[a] <= 1.5 * f.step!) return v + (((f.values[b] as number) - v) * (t - f.times[a])) / (f.times[b] - f.times[a])
  return t - f.times[a] < f.step! ? v : null
}

// how often a drawn line starts anew: at its first point, and after every time it has no data
const segments = (f: Frame) => f.times.filter((t, i) => i === 0 || t - f.times[i - 1] > f.step! * 1.5).length
function drawnSegments(row: (number | null | undefined)[]) {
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

const join = { id: 'joinByField', options: {} }
const total = { id: 'calculateField', options: { mode: 'reduceRow', reduce: { reducer: 'sum', include: ['s0', 's1'] }, alias: 'Total' } }
const made: [string, { id: string; options: Record<string, unknown> }[], number][] = [
  ['a sum', [total], 1],
  ['two calculations, the second on the first', [{ id: 'calculateField', options: { mode: 'binary', binary: { left: 's0', operator: '+', right: 's1' }, alias: 'AB' } }, { id: 'calculateField', options: { mode: 'binary', binary: { left: 'AB', operator: '-', right: 's0' }, alias: 'Total' } }], 0],
  ['a join, then a sum', [join, total], 1],
  ['a wide step, then a sum', [{ id: 'prepareTimeSeries', options: { format: 'wide' } }, total], 1],
  ['a merge, then a sum', [{ id: 'merge', options: {} }, total], 1],
  ['a join backwards, then a sum', [join, { id: 'sortBy', options: { sort: [{ field: 'Time', desc: true }] } }, total], 1],
  // labels to fields renames the columns, so this sum takes every one
  ['labels to fields, then a sum', [{ id: 'labelsToFields', options: {} }, { id: 'calculateField', options: { mode: 'reduceRow', reduce: { reducer: 'sum' }, alias: 'Total' } }], 1],
]

describe('a made column has the values worked out apart', () => {
  it.each(made)('after %s', (name, chain, first) => {
    for (let seed = 1; seed <= 60; seed++) {
      const next = random(seed)
      const frames = [series(next, 0), series(next, 1)]
      const out = tablesToFrames(runTransforms(framesToTables(frames), chain).tables)
      const sum = out.find((f) => f.name === 'Total')!
      sum.times.forEach((t, i) => {
        const [a, b] = frames.map((f) => at(f, t))
        const want = first ? (a === null && b === null ? null : (a ?? 0) + (b ?? 0)) : a === null || b === null ? null : b
        if (want === null) expect(sum.values[i], `${name} seed ${seed} at ${t}`).toBeNull()
        else expect(sum.values[i], `${name} seed ${seed} at ${t}`).toBeCloseTo(want, 6)
      })
      // no series' line is broken more often than its own holes
      const drawn = withGaps(out)
      const times = [...new Set(drawn.flatMap((f) => f.times))].sort((x, y) => x - y)
      const rows = drawn.map((f) => { const own = new Map(f.times.map((t, i) => [t, f.values[i]])); return times.map((t) => own.get(t) ?? null) })
      const joined = joinRows(times, rows, drawn, drawn.map(() => false))
      for (const f of frames) {
        const k = drawn.findIndex((d) => d.name === f.name)
        if (k < 0) continue
        expect(drawnSegments(joined[k]), `${name} seed ${seed} ${f.name}`).toBeLessThanOrEqual(segments(f))
      }
    }
  })
})

