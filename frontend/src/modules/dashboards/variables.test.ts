import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { ALL, interpolate, interpolatePrometheus, REFERENCE, type Scope, type ScopeVariable } from './variables'

// The answers Grafana 13.3.0's own code gave (scenes 9.0.0's sceneInterpolator and formats, the Prometheus data
// source's applyTemplateVariables), which dashboards-service's internal/variables is held to: 793
// templates, each with the default format and as a Prometheus query. The screens' port answers each the same.

interface Oracle {
  from: number
  to: number
  interval: string
  intervalMs: number
  variables: { name: string; type: string; allValue?: string; multi: boolean; includeAll: boolean; value: unknown; text: unknown; options?: { value: string }[] }[]
  cases: { template: string; glob: string; prometheus: string }[]
}

const oracle = JSON.parse(gunzipSync(readFileSync('../services/dashboards-service-go/internal/variables/testdata/grafana-13.3.0-variables.json.gz')).toString('utf8')) as Oracle
const strs = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.map(String) : [])
const scope: Scope = {
  fromMs: oracle.from,
  toMs: oracle.to,
  interval: oracle.interval,
  intervalMs: oracle.intervalMs,
  variables: oracle.variables.map((v): ScopeVariable => ({
    name: v.name, kind: v.type, multi: v.multi, includeAll: v.includeAll, allValue: v.allValue, value: strs(v.value), text: strs(v.text),
    options: (v.options ?? []).map((o) => o.value),
  })),
}

describe('interpolate and interpolatePrometheus', () => {
  it('write every template as Grafana 13.3.0 does, with the default format and as a Prometheus query', () => {
    const cases = oracle.cases.filter((c) => !c.glob.includes('UNSUPPORTED'))
    expect(cases.length).toBeGreaterThan(600)
    const wrong = cases.flatMap((c) => {
      const glob = interpolate(c.template, scope).text
      const prom = interpolatePrometheus(c.template, scope).text
      return glob === c.glob && prom === c.prometheus ? [] : [{ template: c.template, glob, want: c.glob, prom, wantProm: c.prometheus }]
    })
    expect(wrong.slice(0, 5)).toEqual([])
  })

  it('leave and list what they cannot write: a field path, the URL state, a moment pattern, an unknown variable', () => {
    const s: Scope = {
      fromMs: 0, toMs: 1000, interval: '1m', intervalMs: 60000,
      variables: [
        { name: 'ns', kind: 'query', value: ['web'], text: ['web'], options: ['web'] },
        { name: 'loop', kind: 'constant', value: ['x-$loop'], text: ['x-$loop'], options: [] },
      ],
    }
    for (const target of ['${ns.key}', '${ns:queryparam}', '${__from:date:YYYY-MM}', '${__from:text}', '$__org ${__url}', '$nosuch']) {
      const got = interpolate(target, s)
      expect([got.text, got.left.length > 0], target).toEqual([target, true])
    }
    const loop = interpolate('$loop', s)
    expect(loop.text.startsWith('x-x-')).toBe(true)
    expect(loop.left).toHaveLength(1)
    expect(interpolate('$ns', s)).toEqual({ text: 'web', left: [] })
  })

  it('leave references with no end as they are written, in time linear in the text', () => {
    const s: Scope = { fromMs: 0, toMs: 1000, interval: '1m', intervalMs: 60000, variables: [] }
    for (const open of [`\${ns${'.9'.repeat(28)}`, '${ns:'.repeat(20000), '${ns[x'.repeat(20000), `${'${ns['.repeat(20000)}]`, '${ns.b[x'.repeat(15000), `\${ns${'[${ns[]'.repeat(20000)}`]) {
      const began = performance.now()
      expect(interpolate(open, s).text).toBe(open)
      expect(performance.now() - began, open.slice(0, 12)).toBeLessThan(1000)
    }
    expect([...'${a.b.c} ${a.b["x.y"].c:csv} ${a.}'.matchAll(REFERENCE)].map((m) => m[5])).toEqual(['.b.c', '.b["x.y"].c'])
  })

  it('fill the values only the screen knows: the dashboard and the person', () => {
    const s: Scope = { fromMs: 0, toMs: 1000, interval: '1m', intervalMs: 60000, variables: [], builtIns: { __dashboard: 'web RED', __user: 'dev@example.com' } }
    expect(interpolate('$__dashboard by ${__user}', s).text).toBe('web RED by dev@example.com')
  })

  it('write All as the custom all value, raw, and as every option without one', () => {
    const vars = (allValue?: string): Scope => ({
      fromMs: 0, toMs: 1, interval: '', intervalMs: 0,
      variables: [{ name: 'pod', kind: 'query', multi: true, includeAll: true, allValue, value: [ALL], text: ['All'], options: ['a.1', 'b'] }],
    })
    expect(interpolatePrometheus('up{pod=~"$pod"}', vars('.*')).text).toBe('up{pod=~".*"}')
    expect(interpolatePrometheus('up{pod=~"$pod"}', vars()).text).toBe('up{pod=~"(a\\\\.1|b)"}')
    expect(interpolate('${pod:text}', vars('.*')).text).toBe('All')
  })
})

// ai-service's test (test_dashboard_variable_ref.py) reads the same lengths
it.each([[255, 1], [256, 1], [257, 0]])('reads a format of %i characters as ai-service does', (length, found) => {
  expect([...`\${a:${'x'.repeat(length)}}`.matchAll(REFERENCE)]).toHaveLength(found)
})
