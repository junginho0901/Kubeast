import { describe, expect, it } from 'vitest'

import cases from './checks.cases.json'
import { runChecks, withLabel, type CheckInput } from './checks'

interface Case extends CheckInput {
  note: string
  codes: string[]
  fixes?: Record<string, string>
  unchecked?: true
}

describe('what is wrong with an answer that came back', () => {
  it.each(cases as unknown as Case[])('$note: $query', async ({ note: _note, codes, fixes, unchecked, ...input }) => {
    const out = await runChecks(input)
    expect(out.findings.map((f) => f.code).sort()).toEqual([...codes].sort())
    expect(out.unchecked).toBe(unchecked ?? false)
    for (const [id, query] of Object.entries(fixes ?? {})) {
      expect(out.findings.flatMap((f) => f.fixes).find((f) => f.id === id)).toEqual({ id, query })
    }
  })

  it('writes the picked label where the missing one stood', async () => {
    for (const [store, query, want] of [
      ['prometheus', 'sum by (nope) (up)', 'sum by (pod) (up)'],
      ['victorialogs', '* | stats by (nope) count()', '* | stats by (pod) count()'],
      ['tempo', '{} | rate() by (span.nope)', '{} | rate() by (span.pod)'],
    ] as const) {
      const out = await runChecks({ store, query, frames: [{ labels: {}, values: [1] }] })
      const fix = out.findings[0].fixes[0]
      expect(fix.id === 'pickLabel' && withLabel(query, fix, store === 'tempo' ? 'span.pod' : 'pod'), query).toBe(want)
    }
  })

  it('writes the picked label in every place the query groups by the missing one', async () => {
    for (const [store, query, label, want] of [
      ['victorialogs', '* | stats count_uniq(user_id) by (user)', 'pod', '* | stats count_uniq(user_id) by (pod)'],
      ['victorialogs', '* | stats by (a) count()', 'pod', '* | stats by (pod) count()'],
      ['victorialogs', '* | stats sum(pod_bytes) s by (pod)', 'app', '* | stats sum(pod_bytes) s by (app)'],
      ['victorialogs', '* | stats by ("a.b") count()', 'pod', '* | stats by ("pod") count()'],
      ['prometheus', 'sum by (svc) (rate(a_total[5m])) / sum by (svc) (rate(b_total[5m]))', 'service', 'sum by (service) (rate(a_total[5m])) / sum by (service) (rate(b_total[5m]))'],
      ['prometheus', 'sum by (svc) (a) / on (svc) sum by (svc) (b)', 'service', 'sum by (service) (a) / on (service) sum by (service) (b)'],
      ['loki', 'sum by (svc) (count_over_time({a="b"} |= "x" [5m])) / sum by (svc) (count_over_time({a="b"}[5m]))', 'app', 'sum by (app) (count_over_time({a="b"} |= "x" [5m])) / sum by (app) (count_over_time({a="b"}[5m]))'],
      ['prometheus', 'sum by (svc) (sum by (svc, pod) (up))', 'service', 'sum by (service) (sum by (service, pod) (up))'],
      ['prometheus', 'sum by (svc) (a * ignoring (svc, x) group_left (svc) b)', 'service', 'sum by (service) (a * ignoring (svc, x) group_left (service) b)'],
      ['prometheus', 'sum by ("my.svc") (up)', 'service', 'sum by ("service") (up)'],
    ] as const) {
      const out = await runChecks({ store, query, frames: [{ labels: {}, values: [1] }] })
      const fix = out.findings.flatMap((f) => f.fixes).find((f) => f.id === 'pickLabel')
      expect(fix?.id === 'pickLabel' && withLabel(query, fix, label), query).toBe(want)
    }
  })

  it('every code is said in both languages, and each has a case that raises it', async () => {
    const [en, ko] = await Promise.all([import('../../locales/en.json'), import('../../locales/ko.json')])
    const raised = new Set((cases as unknown as Case[]).flatMap((c) => c.codes))
    const said = Object.keys(en.default.dashboards.aiChecks).filter((k) => k !== 'fix' && k !== 'unchecked')
    expect([...raised].sort()).toEqual(said.sort())
    expect(Object.keys(ko.default.dashboards.aiChecks)).toEqual(Object.keys(en.default.dashboards.aiChecks))
  })
})
