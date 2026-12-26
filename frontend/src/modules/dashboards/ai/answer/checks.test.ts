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

  it('every code is said in both languages, and each has a case that raises it', async () => {
    const [en, ko] = await Promise.all([import('../../locales/en.json'), import('../../locales/ko.json')])
    const raised = new Set((cases as unknown as Case[]).flatMap((c) => c.codes))
    const said = Object.keys(en.default.dashboards.aiChecks).filter((k) => k !== 'fix' && k !== 'unchecked')
    expect([...raised].sort()).toEqual(said.sort())
    expect(Object.keys(ko.default.dashboards.aiChecks)).toEqual(Object.keys(en.default.dashboards.aiChecks))
  })
})
