import { describe, expect, it } from 'vitest'

import { readFileSync } from 'node:fs'
import { explain, previewQuery, stepQueries, stepStates, swapChoices, swapOperation } from './hints'
import { OPERATIONS, type BuilderState } from './model'
import { START_PATTERNS, examplesFor } from './patterns'
import { analyze, isComplete, render } from './promql'
import { builderSource } from './source'
import en from '../../locales/en.json'
import ko from '../../locales/ko.json'

const state = (q: string): BuilderState => {
  const a = analyze(q)
  if (!a.ok) throw new Error(q)
  return a.state
}

describe('GR-G12: the starting patterns', () => {
  it.each(START_PATTERNS.map((p) => [p.id, p.expr]))('%s is a query the builder holds and writes back as it is', (_id, expr) => {
    const a = analyze(expr)
    expect(a.ok).toBe(true)
    if (a.ok) {
      expect(isComplete(a.state)).toBe(true)
      expect(render(a.state)).toBe(expr)
    }
  })

  it('every example of every store has its name and hint in both languages', () => {
    const stores = ['prometheus', 'loki', 'victorialogs', 'tempo'] as const
    for (const store of stores) {
      expect(examplesFor(store).length).toBeGreaterThan(0)
      for (const e of examplesFor(store)) {
        for (const lang of [en, ko] as const) {
          const pattern = (lang as { dashboards: { builder: { pattern: Record<string, { name: string; hint: string }> } } }).dashboards.builder.pattern[e.id]
          expect(pattern?.name).toBeTruthy()
          expect(pattern?.hint).toBeTruthy()
        }
      }
    }
  })
})

describe('GR-G13: swapping an operation', () => {
  it('offers the rate family for rate and keeps the range', () => {
    expect(swapChoices('rate')).toEqual(['rate', 'irate', 'increase'])
    expect(swapChoices('avg_over_time')).toContain('max_over_time')
    expect(swapChoices('avg_over_time')).not.toContain('rate')
    expect(swapChoices('quantile_over_time')).toEqual([])
    const s = state('rate(http_requests_total[5m])')
    const next = swapOperation(s.operations[0], 'increase')
    expect(next.id).toBe('increase')
    expect(next.params).toEqual(['5m'])
    expect(render({ ...s, operations: [next] })).toBe('increase(http_requests_total[5m])')
  })

  it('keeps an aggregation\'s grouping when sum becomes max', () => {
    const s = state('sum by (pod) (up)')
    const next = swapOperation(s.operations[0], 'max')
    expect(render({ ...s, operations: [next] })).toBe('max by (pod) (up)')
  })

  it('swaps only within a family', () => {
    expect(swapChoices('histogram_quantile')).toEqual([])
    expect(swapChoices('scalar')).toEqual([])
    expect(swapChoices('sum')).not.toContain('rate')
    const s = state('rate(x_total[5m])')
    expect(swapOperation(s.operations[0], 'sum')).toBe(s.operations[0])
    for (const spec of OPERATIONS) for (const to of swapChoices(spec.id)) expect(swapChoices(to)).toContain(spec.id)
  })
})

describe('MB-G1: what a step preview sends', () => {
  const resolve = (e: string) => e.replace(/\$__rate_interval/g, '1m').replace(/\$namespace/g, 'prod')

  it('writes the variables in, so no $ is left in what is sent', () => {
    for (const p of START_PATTERNS) {
      const s = state(p.expr)
      for (const part of stepStates(s)) {
        const sent = previewQuery(render(part), resolve)
        expect(sent).not.toContain('$')
        expect(sent).not.toBe('')
      }
    }
  })

  it('sends nothing for a query that keeps a variable after the writing', () => {
    expect(previewQuery('rate(x_total[$__rate_interval])')).toBe('')
    expect(previewQuery('x{ns="$other"}', resolve)).toBe('')
    expect(previewQuery('x', () => '')).toBe('')
  })
})

describe('MB-G1: the explain view sends what stepQueries gives', () => {
  const resolve = (e: string) => e.replace(/\$__rate_interval/g, '1m')

  it('gives one query a step, with no $ left, and none for a step it cannot write', () => {
    const s = state('sum by (pod) (rate(x_total{a="b"}[$__rate_interval]))')
    const sent = stepQueries(s, resolve)
    expect(sent).toHaveLength(explain(s).length)
    expect(sent.every((q) => q !== '' && !q.includes('$'))).toBe(true)
    expect(stepQueries(s).filter((q) => q.includes('$'))).toEqual([])
    expect(stepQueries(s)[2]).toBe('')
  })

  it('is what Explain reads: the component takes each step\'s query from it and sends no text of its own', () => {
    const src = readFileSync(new URL('./PromQueryBuilder.tsx', import.meta.url), 'utf8')
    expect(src).toContain('stepQueries(state, resolve)')
    expect(src).toContain("const query = preview ? sends[i] ?? '' : ''")
    expect(src).not.toMatch(/render\(part\)/)
    expect(src).not.toMatch(/ask\(render\(/)
    expect(src.match(/preview\.call\(source, query\)/g)).toHaveLength(1)
  })
})

describe('MB-G1: the query as far as each step', () => {
  it('has one state for each sentence of the explanation, the last one the whole query', () => {
    for (const q of ['up', 'rate(http_requests_total{job="a",code!="500"}[5m])', 'sum by (pod) (rate(x_total{a="b"}[1m])) * 100', 'sum(a_total) / sum(b_total)', 'x offset 1h']) {
      const s = state(q)
      const steps = stepStates(s)
      expect(steps).toHaveLength(explain(s).length)
      expect(render(steps[steps.length - 1])).toBe(render(s))
    }
  })

  it('writes the prefixes a person would run', () => {
    const s = state('sum by (pod) (rate(x_total{a="b"}[1m]))')
    expect(stepStates(s).map(render)).toEqual(['x_total', 'x_total{a="b"}', 'rate(x_total{a="b"}[1m])', 'sum by (pod) (rate(x_total{a="b"}[1m]))'])
  })

  it('reads only when preview is called, counts it, and answers series and first value', async () => {
    let asked = 0
    const api = {
      metrics: async () => ({ available: true, metrics: [] }),
      labels: async () => ({ names: [], values: [] }),
      instant: async (_c: string, q: string) => {
        asked += 1
        return { available: true, results: [{ metric: {}, value: q.length }, { metric: {}, value: 1 }] }
      },
    }
    const src = builderSource({ cluster: 'c', read: (_k, run) => run(), api: api as never, maxReads: 1 })
    expect(asked).toBe(0)
    const a = await src.preview?.('up')
    expect(a).toEqual({ series: 2, sample: 2 })
    expect(src.reads()).toBe(1)
    expect((await src.preview?.('up'))?.failed).toBe('budget')
    expect(asked).toBe(1)
  })
})
