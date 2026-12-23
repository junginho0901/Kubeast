import { describe, expect, it } from 'vitest'

import type { Frame } from '../queries'
import type { Panel } from '../model'
import { requestBody } from '../ai/assist'
import cases from './slo.cases.json'
import { sloOf, sloOptions } from './slo'

// The SLO figures both languages work out: ai-service's slo_of (its pytest runs the same file) gives the AI explanation these
// numbers as facts, so they must be the panel's own.

describe('the settings an SLO panel sends for its explanation', () => {
  const input = (kind: string, options?: string) => ({
    task: 'explain_panel' as const, text: '', answers: {}, metrics: [], labels: [], dashboardId: 'd', tries: 0, lang: 'en', time: { from: 'now-1h', to: 'now' }, window: null,
    panel: { kind, title: 'SLO', unit: '', queries: [], thresholds: [], suggested: [], error: '', empty: false, options },
  })
  it('sends the objective, service and expected codes of an slo panel, and nothing for another kind', () => {
    const body = requestBody(input('slo', '{"objective":99.5,"service":"api","expected":{"*":["503"]}}'))
    expect(body.panel).toMatchObject({ slo: { objective: 99.5, service: 'api', expected: { '*': ['503'] } } })
    expect(requestBody(input('slo', 'not json')).panel).toMatchObject({ slo: { objective: 99.9, service: '', expected: {} } })
    expect('slo' in requestBody(input('timeseries', '{"objective":99.5}')).panel).toBe(false)
  })
})

describe('the SLO figures held equal with ai-service', () => {
  for (const c of cases) {
    it(c.name, () => {
      const frames: Frame[] = c.series.map((s) => ({ refId: s.ref, name: s.ref, labels: s.labels as Record<string, string>, times: s.values.map((_, i) => 60 * i), values: s.values }))
      const r = sloOf(frames, sloOptions({ options: c.options } as unknown as Panel))
      expect(r.state).toBe(c.expect.state)
      expect(r.total).toBeCloseTo(c.expect.total, 9)
      expect(r.errors).toBeCloseTo(c.expect.errors, 9)
      const shown = (c as { shown?: { availability: number; budget: number; burn: number } }).shown
      if (shown && r.availability !== null && r.remaining !== null && r.burn !== null) {
        const up = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d
        expect([up(r.availability, 3), up(r.remaining * 100, 1), up(r.burn, 2)]).toEqual([shown.availability, shown.budget, shown.burn])
      }
      for (const k of ['availability', 'remaining', 'burn'] as const) {
        const want = c.expect[k]
        if (want === null) expect(r[k]).toBeNull()
        else expect(r[k]).toBeCloseTo(want, 9)
      }
    })
  }
})
