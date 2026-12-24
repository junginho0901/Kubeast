import { describe, expect, it } from 'vitest'
import type { Panel } from '../model'
import type { ObsSources } from '@/utils/obsSources'
import type { CRDInfo } from '@/services/api/types'
import { alertExpr, alertName, chatText, durationText, inputOf, objectName, problems, ruleCrdState, ruleDraftOn, ruleYaml, seedOfPanel, seedOfService, spanFamily, suggestedThreshold, type RuleInput } from './ruleDraft'

const base = (patch: Partial<RuleInput> = {}): RuleInput => ({ ...inputOf({ expr: 'sum(rate(http_requests_total[5m]))', title: 'API request rate', from: 'panel' }), threshold: 100, ...patch })

describe('alert rule YAML', () => {
  it('writes one PrometheusRule holding the query, the threshold, the wait and the severity', () => {
    const y = ruleYaml(base())
    expect(y).toContain('kind: PrometheusRule')
    expect(y).toContain('  name: kubeast-alert-api-request-rate')
    expect(y).toContain('  namespace: monitoring')
    expect(y).toContain('        - alert: KubeastAPIRequestRate')
    expect(y).toContain('          expr: |-\n            (sum(rate(http_requests_total[5m]))) > 100\n')
    expect(y).toContain('          for: 5m\n')
    expect(y).toContain('            severity: warning\n')
    expect(y.endsWith('\n')).toBe(true)
  })
  it('holds a query over several lines inside the comparison, and leaves out a wait of none', () => {
    const y = ruleYaml(base({ expr: 'sum(a)\n/\nsum(b)', forSeconds: 0, op: '<', threshold: 0.5 }))
    expect(y).toContain('            (\n              sum(a)\n              /\n              sum(b)\n            ) < 0.5\n')
    expect(y).not.toContain('for:')
  })
  it('writes the selector label only when both halves are given, quoted', () => {
    expect(ruleYaml(base())).not.toContain('\n  labels:')
    const y = ruleYaml(base({ selectorKey: 'release', selectorValue: 'kube-prometheus-stack' }))
    expect(y).toContain('  labels:\n    release: "kube-prometheus-stack"\n')
  })
  it('keeps a title with quotes or braces a harmless summary', () => {
    const y = ruleYaml(base({ title: 'a "b" {{ $value }}\nx: y' }))
    const summary = y.split('\n').find((l) => l.includes('summary:')) ?? ''
    expect(summary).not.toContain('{')
    expect(summary).not.toContain('\n')
    expect(JSON.parse(summary.split('summary: ')[1])).toContain('a "b"')
  })
  it('writes nothing while a field is wrong', () => {
    expect(ruleYaml(base({ threshold: null }))).toBe('')
    expect(ruleYaml(base({ expr: 'up{ns="$ns"}' }))).toBe('')
  })
})

describe('names and durations', () => {
  it('names the alert from the title, or from the query when the title has no letters', () => {
    expect(alertName('API request rate', 'x')).toBe('KubeastAPIRequestRate')
    expect(alertName('CPU 사용률', 'x')).toBe('KubeastCPU')
    expect(alertName('사용률', 'sum(rate(http_requests_total[5m]))')).toBe('KubeastHttpRequestsTotal')
    expect(alertName('', '')).toMatch(/^Kubeast[A-Za-z]+$/)
    expect(alertName('9 lives', 'x')).toBe('KubeastLives')
    expect(alertName('x'.repeat(200), 'x').length).toBe(64)
  })
  it('turns the alert name into a lower-case object name of at most 63 characters', () => {
    expect(objectName('KubeastApiRequestRate')).toBe('kubeast-alert-api-request-rate')
    expect(objectName(alertName('x'.repeat(200), 'x')).length).toBeLessThanOrEqual(63)
    expect(objectName('KubeastA_b')).toMatch(/^[a-z0-9-]+$/)
  })
  it('writes Prometheus durations', () => {
    expect([0, 30, 60, 300, 3600, 5400, 3661, 86_400].map(durationText)).toEqual(['0s', '30s', '1m', '5m', '1h', '1h30m', '1h1m1s', '24h'])
  })
  it('compares with the panel kept as it is', () => {
    expect(alertExpr({ expr: ' up ', op: '>=', threshold: -1 })).toBe('(up) >= -1')
  })
})

describe('what stands in the way of a draft', () => {
  const codes = (p: Partial<RuleInput>) => problems(base(p)).map((x) => `${x.field}.${x.code}`)
  it('is clear for the starting form once a threshold is given', () => {
    expect(codes({})).toEqual([])
  })
  it('refuses an empty, variable, masked, long or non-PromQL query', () => {
    expect(codes({ expr: '  ' })).toEqual(['expr.empty'])
    expect(codes({ expr: 'up{a="$a"}' })).toEqual(['expr.variable'])
    expect(codes({ expr: 'up{a="<REDACTED:token>"}' })).toEqual(['expr.placeholder'])
    expect(codes({ expr: 'up'.repeat(3000) })).toEqual(['expr.long'])
  })
  it('refuses a query holding a line separator or control character, so no second rule can be slipped into the YAML', () => {
    const evil = 'up{job=`x\r        - alert: Evil\r          expr: vector(1)\r          annotations:\r            z: x`}'
    expect(codes({ expr: evil })).toEqual(['expr.control'])
    expect(ruleYaml(base({ expr: evil }))).toBe('')
    for (const c of ['\r', '\u0085', '\u2028', '\u2029', '\u000B', '\u0000']) expect(codes({ expr: `up${c}== 1` })).toEqual(['expr.control'])
    expect(codes({ expr: 'sum(\n\tup)' })).toEqual([])
  })
  it('refuses a missing threshold, a wait past a day, a bad namespace and a half selector', () => {
    expect(codes({ threshold: null })).toEqual(['threshold.missing'])
    expect(codes({ threshold: Number.NaN })).toEqual(['threshold.missing'])
    expect(codes({ forSeconds: 86_401 })).toEqual(['for.range'])
    expect(codes({ forSeconds: 1.5 })).toEqual(['for.range'])
    expect(codes({ namespace: 'Mon_itoring' })).toEqual(['namespace.name'])
    expect(codes({ selectorKey: 'release' })).toEqual(['selector.half'])
    expect(codes({ selectorKey: 'a b', selectorValue: 'c' })).toEqual(['selector.name'])
  })
})

describe('where a draft starts', () => {
  const panel = (p: Partial<Panel>): Panel => ({ kind: 'timeseries', title: 'CPU', ...p })
  it('takes the first shown PromQL query and the first threshold step above the base', () => {
    const p = panel({
      queries: [{ refId: 'A', store: 'prometheus', expr: 'a', hide: true }, { refId: 'B', store: 'loki', expr: '{app="x"}' }, { refId: 'C', store: 'prometheus', expr: ' rate(c[1m]) ' }],
      fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ value: null, color: 'green' }, { value: 80, color: 'red' }] } },
    })
    expect(seedOfPanel(p)).toEqual({ expr: 'rate(c[1m])', title: 'CPU', threshold: { op: '>', value: 80 }, from: 'panel' })
  })
  it('suggests no threshold for percentage steps or none, and no seed when no query can be held', () => {
    expect(suggestedThreshold(panel({ fieldDefaults: { thresholds: { mode: 'percentage', steps: [{ value: null, color: 'g' }, { value: 80, color: 'r' }] } } }))).toBeUndefined()
    expect(suggestedThreshold(panel({}))).toBeUndefined()
    expect(seedOfPanel(panel({ queries: [{ refId: 'A', store: 'prometheus', expr: 'up{n="$n"}' }] }))).toBeNull()
    expect(seedOfPanel(panel({ queries: [{ refId: 'A', store: 'loki', expr: '{a="b"}' }] }))).toBeNull()
    expect(seedOfPanel(panel({}))).toBeNull()
  })
  it('seeds a trace explorer service only over span metrics the cluster has', () => {
    const tempo = ['traces_spanmetrics_calls_total', 'traces_spanmetrics_latency_bucket']
    const otel = ['traces_span_metrics_calls_total', 'traces_span_metrics_duration_bucket']
    expect(spanFamily(['up'])).toBeNull()
    expect(seedOfService('checkout', 'errors', ['up'])).toBeNull()
    expect(seedOfService('checkout', 'errors', tempo)?.expr).toBe('sum(rate(traces_spanmetrics_calls_total{service="checkout",status_code="STATUS_CODE_ERROR"}[5m])) / sum(rate(traces_spanmetrics_calls_total{service="checkout"}[5m]))')
    expect(seedOfService('checkout', 'latency', tempo)?.expr).toBe('histogram_quantile(0.95, sum by (le) (rate(traces_spanmetrics_latency_bucket{service="checkout"}[5m])))')
    expect(seedOfService('checkout', 'errors', otel)?.expr).toContain('service_name="checkout"')
    // the Collector's duration unit is not known, so no latency seed
    expect(seedOfService('checkout', 'latency', otel)).toBeNull()
    // a name that could break out of the selector
    expect(seedOfService('a"} or vector(1) #', 'errors', tempo)).toBeNull()
    expect(seedOfService('a\nb', 'errors', tempo)).toBeNull()
  })
})

describe('the button', () => {
  const sources = (p: 'on' | 'off' | 'unknown', ai: 'on' | 'off' | 'unknown') => ({ sources: { prometheus: p, ai } }) as unknown as ObsSources
  const crd = (group: string, kind: string): CRDInfo => ({ name: `${kind}.${group}`, group, version: 'v1', scope: 'Namespaced', kind })
  it('reads the rule kind among the CRDs, and unknown while unread or failed', () => {
    expect(ruleCrdState(undefined, false)).toBe('unknown')
    expect(ruleCrdState([crd('monitoring.coreos.com', 'PrometheusRule')], true)).toBe('unknown')
    expect(ruleCrdState([crd('monitoring.coreos.com', 'ServiceMonitor')], false)).toBe('off')
    expect(ruleCrdState([crd('example.com', 'PrometheusRule')], false)).toBe('off')
    expect(ruleCrdState([crd('monitoring.coreos.com', 'PrometheusRule')], false)).toBe('on')
  })
  it('is drawn only when every source is known to be there (unknown hides it)', () => {
    expect(ruleDraftOn(sources('on', 'on'), 'on')).toBe(true)
    for (const [p, a, c] of [['off', 'on', 'on'], ['unknown', 'on', 'on'], ['on', 'off', 'on'], ['on', 'unknown', 'on'], ['on', 'on', 'off'], ['on', 'on', 'unknown']] as const) {
      expect(ruleDraftOn(sources(p, a), c), `${p} ${a} ${c}`).toBe(false)
    }
  })
})

describe('the hand-off', () => {
  it('is the draft as written, the one past read and what is asked, and nothing else', () => {
    const text = chatText({ cluster: 'prod', yaml: 'a: 1\n', backtest: 'It fired twice.', intro: 'Create it.', ask: 'Apply it' })
    expect(text).toBe('Create it.\n\n```yaml\na: 1\n```\n\nIt fired twice.\n\nApply it (prod)')
    expect(chatText({ cluster: 'c', yaml: 'a', backtest: '', intro: 'i', ask: 'k' })).toBe('i\n\n```yaml\na\n```\n\nk (c)')
  })
})
