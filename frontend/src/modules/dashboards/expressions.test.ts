import { describe, expect, it } from 'vitest'
import type { Query } from './model'
import type { Frame } from './queries'
import { applyExpressions, evalMath, evalReduce, expressionInputs, feedsOf, isExpression, runExpressions } from './expressions'
import { panelRequests } from './queries'
import { transformResult } from './transforms'
import { mergePins } from './pins'
import { mergeCompare } from './timeCompare'

const f = (refId: string, labels: Record<string, string>, values: (number | null)[]): Frame => ({ refId, name: refId, labels, times: values.map((_, i) => i + 1), values })
const expr = (refId: string, ext: Record<string, unknown>, hide = false): Query => ({ refId, hide, ext: { datasource: { type: '__expr__', uid: '__expr__' }, ...ext } })

describe('expressions', () => {
  it('knows a Math and a Reduce target and what they read', () => {
    const m = expr('C', { type: 'math', expression: '$A / ${B} * 100' })
    expect(isExpression(m)).toBe(true)
    expect(expressionInputs(m)).toEqual(['A', 'B'])
    expect(isExpression(expr('D', { type: 'resample', expression: 'A' }))).toBe(false)
    expect(expressionInputs(expr('R', { type: 'reduce', expression: 'A', reducer: 'max' }))).toEqual(['A'])
    expect([...feedsOf([m, expr('R', { type: 'reduce', expression: 'C', reducer: 'max' })])].sort()).toEqual(['A', 'B', 'C'])
  })

  it('computes a ratio of two series point by point, matching series by their labels', () => {
    const by = new Map([['A', [f('A', { pod: 'x' }, [1, 2, 4]), f('A', { pod: 'y' }, [3, 3, 3])]], ['B', [f('B', { pod: 'y' }, [6, 3, 1]), f('B', { pod: 'x' }, [2, 4, 8])]]])
    const out = evalMath('$A / $B * 100', by)!
    expect(out.map((s) => [s.labels.pod, s.values])).toEqual([['x', [50, 50, 50]], ['y', [50, 100, 300]]])
  })

  it('works out operators, functions, a number against a series and a division by zero', () => {
    const by = new Map([['A', [f('A', {}, [1, -2, null])]]])
    expect(evalMath('abs($A) + 1', by)![0].values).toEqual([2, 3, null])
    expect(evalMath('$A > 0 && $A < 5', by)![0].values).toEqual([1, 0, null])
    expect(evalMath('1 / ($A - 1)', by)![0].values).toEqual([null, -1 / 3, null])
    expect(evalMath('$Z + 1', by)).toBeNull()
    expect(evalMath('$A +', by)).toBeNull()
    expect(evalMath('1 + 2', by)).toBeNull()
  })

  it('reduces each series to one value, by the mode for nulls', () => {
    const input = [f('A', { a: '1' }, [1, null, 3]), f('A', { a: '2' }, [2, 4, 6])]
    expect(evalReduce(input, 'max', 'strict', 0)!.map((s) => s.values)).toEqual([[null], [6]])
    expect(evalReduce(input, 'sum', 'dropNN', 0)!.map((s) => s.values)).toEqual([[4], [12]])
    expect(evalReduce(input, 'mean', 'replaceNN', 5)!.map((s) => s.values)).toEqual([[3], [4]])
    expect(evalReduce(input, 'nope', 'strict', 0)).toBeNull()
  })

  it('drops the hidden inputs and puts each expression in its place', () => {
    const queries: Query[] = [{ refId: 'A', hide: true }, { refId: 'B', hide: true }, expr('C', { type: 'math', expression: '$A / $B' }), { refId: 'D' }]
    const out = applyExpressions(queries, [f('A', {}, [4]), f('B', {}, [2]), f('D', {}, [9])])
    expect(out.map((s) => [s.refId, s.name, s.values])).toEqual([['C', 'C', [2]], ['D', 'D', [9]]])
    const same = [f('A', {}, [1])]
    expect(applyExpressions([{ refId: 'A' }], same)).toBe(same)
  })

  it('reads the hidden queries an expression names and sends nothing for the expression', () => {
    const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up', hide: true }, { refId: 'B', store: 'prometheus', expr: 'down', hide: true }, expr('C', { type: 'math', expression: '$A / 1' })] }
    const reqs = panelRequests(panel as never, { widthPx: 800, fromMs: 0, toMs: 3_600_000, cluster: 'c', scope: { variables: [], fromMs: 0, toMs: 3_600_000, interval: '', intervalMs: 0 } } as never)
    expect(reqs.map((r) => r.refId)).toEqual(['A'])
  })

  it('draws the expression through the panel path, whatever the transformations', () => {
    const queries: Query[] = [{ refId: 'A', hide: true }, expr('C', { type: 'math', expression: '$A * 2' })]
    const out = transformResult({ frames: [f('A', {}, [1, 2])], moreSeries: 0, logs: [], logsTruncated: false }, undefined, 'timeseries', queries)
    expect(out.result.frames.map((s) => s.values)).toEqual([[2, 4]])
  })
})

describe('expressions as Grafana 13.4 works them out', () => {
  const run = (queries: Query[], frames: Frame[]) => applyExpressions(queries, frames)
  const A = expr('C', { type: 'math', expression: '$A / $B' })
  const hidden = (refId: string): Query => ({ refId, hide: true, expr: 'x' })

  it('joins a series with no labels to every series, and a set to the one whose labels are a subset', () => {
    const a = ['a', 'b', 'c'].map((p, i) => f('A', { pod: p }, [i + 1, i + 2]))
    const out = run([hidden('A'), hidden('B'), A], [...a, f('B', {}, [1, 1])])
    expect(out.map((s) => [s.labels, s.values])).toEqual([[{ pod: 'a' }, [1, 2]], [{ pod: 'b' }, [2, 3]], [{ pod: 'c' }, [3, 4]]])
    const two = run([hidden('A'), hidden('B'), A], [f('A', { host: 'h1', dc: 'm' }, [4]), f('A', { host: 'h2', dc: 'm' }, [8]), f('B', { host: 'h1' }, [2]), f('B', { host: 'h2' }, [4])])
    expect(two.map((s) => [s.labels, s.values])).toEqual([[{ host: 'h1', dc: 'm' }, [2]], [{ host: 'h2', dc: 'm' }, [2]]])
    // different labels, one item each, join; many items without a shared label do not
    expect(run([hidden('A'), hidden('B'), A], [f('A', { x: '1' }, [4]), f('B', { y: '2' }, [2])]).length).toBe(1)
    expect(run([hidden('A'), hidden('B'), A], [f('A', { x: '1' }, [4]), f('A', { x: '2' }, [4]), f('B', { y: '2' }, [2]), f('B', { y: '3' }, [2])])).toEqual([])
  })

  it('works a Reduce result as a number against every point of a series', () => {
    const q = [hidden('A'), expr('B', { type: 'reduce', expression: 'A', reducer: 'max' }, true), A]
    const out = run(q, [f('A', { p: 'x' }, [1, 2, 4]), f('A', { p: 'y' }, [2, 4, 2])])
    expect(out.map((s) => s.values)).toEqual([[0.25, 0.5, 1], [0.5, 1, 0.5]])
  })

  it('reduces as the docs say: count is the points, last ignores strict, an empty series sums to 0', () => {
    const s = [f('A', {}, [null, 2, 3])]
    const r = (reducer: string, mode: string, input = s) => evalReduce(input, reducer, mode, 7)![0].values[0]
    expect([r('count', 'strict'), r('count', 'dropNN'), r('last', 'strict'), r('sum', 'strict'), r('sum', 'dropNN'), r('sum', 'replaceNN'), r('mean', 'replaceNN')]).toEqual([3, 2, 3, null, 5, 12, 4])
    expect([r('sum', 'strict', [f('A', {}, [])]), r('max', 'strict', [f('A', {}, [])])]).toEqual([0, null])
  })

  it('reads 0x2A, 072, ${a name}, infn() and ** as Grafana does', () => {
    const by = new Map([['my var', [f('my var', {}, [1, 2, 3])]]])
    expect(evalMath('${my var} + 0x2A', by)![0].values).toEqual([43, 44, 45])
    expect(evalMath('${my var} + 072', by)![0].values).toEqual([59, 60, 61])
    expect(evalMath('${my var} ** 2 ** 2', by)![0].values).toEqual([1, 16, 81])
    expect(evalMath('-${my var} ** 2', by)![0].values).toEqual([1, 4, 9])
    expect(evalMath('${my var} == infn()', by)![0].values).toEqual([0, 0, 0])
    expect(evalMath('is_null(${my var})', new Map([['my var', [f('my var', {}, [1, null])]]]))![0].values).toEqual([0, 1])
  })

  it('works expressions in the order they depend on, and says which it could not work out', () => {
    const q = [hidden('A'), expr('B', { type: 'math', expression: '$C + 1' }), expr('C', { type: 'math', expression: '$A * 2' }, true)]
    expect(run(q, [f('A', {}, [1, 2])]).map((s) => [s.refId, s.values])).toEqual([['B', [3, 5]]])
    const bad = [hidden('A'), expr('D', { type: 'math', expression: '$A == nothing($A)' }), expr('R', { type: 'resample', expression: 'A', window: '10s' })]
    const r = runExpressions(bad, [f('A', {}, [1])])
    expect(r.failed.sort()).toEqual(['D', 'R'])
    expect(r.frames).toEqual([])
  })

  it('names a result by its letter and metric, with the labels in braces and no __name__ label inside them', () => {
    const out = run([hidden('A'), expr('C', { type: 'math', expression: '$A * 2' })], [f('A', { __name__: 'node_memory_MemTotal_bytes', cluster: 'k' }, [1])])
    expect(out.map((s) => s.name)).toEqual(['C node_memory_MemTotal_bytes {cluster="k"}'])
    expect(run([hidden('A'), expr('C', { type: 'math', expression: '$A * 2' })], [f('A', { __name__: 'up' }, [1])]).map((s) => s.name)).toEqual(['C up'])
  })

  it('works the comparison and each pinned value out apart from the panel\'s own', () => {
    const q = [hidden('A'), hidden('B'), A]
    const now = [f('A', { pod: 'a' }, [10, 10]), f('B', { pod: 'a' }, [2, 2])]
    const before = [f('A', { pod: 'a' }, [10, 10]), f('B', { pod: 'a' }, [10, 10])].map((x) => ({ ...x, group: 'cmp', tail: ' (1d earlier)' }))
    const out = run(q, [...now, ...before])
    expect(out.map((s) => [s.name, s.values, s.group])).toEqual([['C {pod="a"}', [5, 5], undefined], ['C {pod="a"} (1d earlier)', [1, 1], 'cmp']])
    const twice = run([hidden('A'), expr('D', { type: 'math', expression: '$A * 2' })], [f('A', { pod: 'a' }, [1]), { ...f('A', { pod: 'a' }, [1]), group: 'pin0', tail: ' [x]' }])
    expect(twice.map((s) => s.name)).toEqual(['D {pod="a"}', 'D {pod="a"} [x]'])
  })

  it('keeps a comparison\'s and a pin\'s name tail through mergeCompare and mergePins', () => {
    const own = [f('A', { pod: 'a' }, [10]), f('B', { pod: 'a' }, [2]), f('A~cmp', { pod: 'a' }, [10]), f('B~cmp', { pod: 'a' }, [10]), f('A~pin0', { pod: 'a' }, [4]), f('B~pin0', { pod: 'a' }, [2])]
    const merged = mergePins(mergeCompare({ frames: own } as never, 86_400_000, '1d earlier'), { variable: 'v', values: ['x'] })
    const out = applyExpressions([hidden('A'), hidden('B'), A], merged.frames)
    expect(out.map((s) => [s.name, s.values])).toEqual([['C {pod="a"}', [5]], ['C {pod="a"} (1d earlier)', [1]], ['C {pod="a"} [x]', [2]]])
  })

  it('reads ** left to right (2 ** 3 ** 2 is 64, not 512)', () => {
    expect(evalMath('$A ** 3 ** 2', new Map([['A', [f('A', {}, [2])]]]))![0].values).toEqual([64])
    expect(evalMath('$A ** 2 ** 3', new Map([['A', [f('A', {}, [2])]]]))![0].values).toEqual([64])
  })

  it('a null with strict mode gives no value for sum, mean, min and max', () => {
    for (const reducer of ['sum', 'mean', 'min', 'max']) expect(evalReduce([f('A', {}, [1, null, 3])], reducer, 'strict', 0)![0].values).toEqual([null])
  })

  it('never throws: a name of Object.prototype, a very deep nesting, a very long series or chain is an expression not worked out', () => {
    const q = (text: string): Query[] => [hidden('A'), expr('B', { type: 'math', expression: text })]
    const a = [f('A', {}, [1, 2])]
    for (const text of ['$A * valueOf(1)', 'hasOwnProperty(1)', 'constructor(2)', `${'('.repeat(1000)}$A${')'.repeat(1000)}`, `${'-'.repeat(5000)}$A`]) {
      const r = runExpressions(q(text), a)
      expect([text.slice(0, 20), r.failed, r.frames]).toEqual([text.slice(0, 20), ['B'], []])
    }
    const odd = runExpressions([hidden('A'), expr('B', { type: 'reduce', expression: 'A', reducer: 'valueOf' })], a)
    expect([odd.failed, odd.frames]).toEqual([['B'], []])
    const long = f('A', {}, Array.from({ length: 200_000 }, (_, i) => i))
    const big = runExpressions([hidden('A'), expr('B', { type: 'reduce', expression: 'A', reducer: 'max' })], [long])
    expect(big.frames[0].values).toEqual([199_999])
    const chain = [hidden('A'), ...Array.from({ length: 20_000 }, (_, i) => expr(`E${i}`, { type: 'math', expression: i === 0 ? '$A + 1' : `$E${i - 1} + 1` })).reverse()]
    expect(() => runExpressions(chain, a)).not.toThrow()
    const r = transformResult({ frames: a } as never, [], 'timeseries', q('$A * valueOf(1)'))
    expect(r.exprFailed).toEqual(['B'])
  })

  it('does not take a name of Object.prototype for a function or a reducer', () => {
    const q = (text: string): Query[] => [hidden('A'), expr('B', { type: 'math', expression: text })]
    const a = [f('A', {}, [1, 2])]
    for (const text of ['$A * constructor(2)', '$A * toString(2)', '$A * constructor($A)']) expect([text, runExpressions(q(text), a).failed]).toEqual([text, ['B']])
    for (const reducer of ['constructor', 'toString', 'valueOf']) expect(evalReduce(a, reducer, 'strict', 0)).toBeNull()
  })

  it('stacks 100 parentheses, nested functions or signs, and no more', () => {
    const by = new Map([['A', [f('A', {}, [1, 2])]]])
    expect(evalMath(`${'('.repeat(90)}$A${')'.repeat(90)}`, by)![0].values).toEqual([1, 2])
    expect(evalMath(`${'abs('.repeat(90)}$A${')'.repeat(90)}`, by)![0].values).toEqual([1, 2])
    expect(evalMath(`${'-'.repeat(90)}$A`, by)![0].values).toEqual([1, 2])
    for (const n of [101, 150]) {
      expect(evalMath(`${'('.repeat(n)}$A${')'.repeat(n)}`, by)).toBeNull()
      expect(evalMath(`${'-'.repeat(n)}$A`, by)).toBeNull()
    }
  })

  it('works a chain the same whatever order it is written in', () => {
    const a = [f('A', {}, [1, 2])]
    const chain = (n: number): Query[] => Array.from({ length: n }, (_, i) => expr(`E${i}`, { type: 'math', expression: i === 0 ? '$A + 1' : `$E${i - 1} + 1` }))
    for (const n of [100, 101, 150, 20_000]) {
      const forward = runExpressions([hidden('A'), ...chain(n)], a)
      const back = runExpressions([hidden('A'), ...chain(n).reverse()], a)
      expect([forward.failed, back.failed]).toEqual([[], []])
      expect(forward.frames.find((s) => s.refId === `E${n - 1}`)?.values).toEqual([1 + n, 2 + n])
      expect(back.frames.find((s) => s.refId === `E${n - 1}`)?.values).toEqual([1 + n, 2 + n])
    }
    // a ring, and an expression that reads itself, are not worked out
    const ring = [hidden('A'), expr('X', { type: 'math', expression: '$Y + 1' }), expr('Y', { type: 'math', expression: '$X + 1' }), expr('Z', { type: 'math', expression: '$Z + 1' })]
    expect(runExpressions(ring, a).failed.sort()).toEqual(['X', 'Y', 'Z'])
  })

  it('a Reduce whose replacement for a null is not a number is not worked out, whatever the reducer', () => {
    const a = [f('A', {}, [1, null, 3])]
    for (const reducer of ['sum', 'mean', 'min', 'max', 'count', 'last']) {
      for (const bad of [{}, 'x', null, [1]]) {
        const r = runExpressions([hidden('A'), expr('R', { type: 'reduce', expression: 'A', reducer, settings: { mode: 'replaceNN', replaceWithValue: bad } })], a)
        expect([reducer, r.failed, r.frames]).toEqual([reducer, ['R'], []])
      }
      // the value is only read in the mode that replaces
      const kept = runExpressions([hidden('A'), expr('R', { type: 'reduce', expression: 'A', reducer, settings: { mode: 'dropNN', replaceWithValue: 'x' } })], a)
      expect(kept.failed).toEqual([])
    }
  })
})
