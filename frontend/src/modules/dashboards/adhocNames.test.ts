import { describe, expect, it } from 'vitest'

import { injectFilters, logNamesAmong } from './adhoc'
import { panelRequests, type PanelContext } from './queries'
import { navEntriesOf } from './panels/valueNav'
import { logNamesOf } from '@/utils/logNames'
import type { Panel } from './model'

// A filter chosen from the log store's values is named as the log store names it; a filter on a name that is no stream
// label has to be read after the selector. The label names here are what the two stores answered, never fixed ones.
const f = (key: string, value = 'shop', operator = '=') => ({ key, operator, value })

for (const [ns, pod] of [['k8s_namespace_name', 'k8s_pod_name'], ['ns_of_app', 'instance_name']]) {
  const names = { namespace: ns, pod, container: 'container' }
  describe(`log names ${ns}, ${pod}`, () => {
    it('lists the filter keys that are a log name other than the metrics name', () => {
      expect(logNamesAmong([f(ns), f(pod), f('container'), f('team')], names)).toEqual([ns, pod])
    })
    it('takes the metrics name in PromQL only where the metrics store has no such label', () => {
      expect(injectFilters('prometheus', 'up', [f(ns)], names, new Set([ns]))).toBe('up{namespace="shop"}')
      expect(injectFilters('prometheus', 'up', [f(ns)], names, new Set())).toBe(`up{${ns}="shop"}`)
      expect(injectFilters('prometheus', 'up', [f(ns)], names)).toBe(`up{${ns}="shop"}`)
    })
  })
}

describe('a filter on a name that is no stream label', () => {
  const streams = new Set(['app', 'namespace'])
  const loki = (expr: string, ...filters: ReturnType<typeof f>[]) => injectFilters('loki', expr, filters, undefined, streams)

  it('is written after the selector, a stream label inside it', () => {
    expect(loki('{app="a"} |= "x"', f('pod', 'w-1'))).toBe('{app="a"} | pod="w-1" |= "x"')
    expect(loki('{app="a"}', f('namespace'), f('pod', 'w-1'), f('level', 'error|warn', '!~'))).toBe('{app="a",namespace="shop"} | pod="w-1" | level!~"error|warn"')
    expect(loki('{app="a"}', { key: 'pod', operator: '=|', value: 'a', values: ['a', 'b.c'] } as never)).toBe('{app="a"} | pod=~"a|b\\\\.c"')
  })
  it('keeps the range of a metric query where LogQL takes it', () => {
    expect(loki('sum(count_over_time({app="a"}[5m]))', f('pod', 'w'))).toBe('sum(count_over_time({app="a"} | pod="w"[5m]))')
    expect(loki('sum(count_over_time({app="a"} |= "x" [$__auto]))', f('pod', 'w'))).toBe('sum(count_over_time({app="a"} | pod="w" |= "x" [$__auto]))')
    expect(loki('rate({app="a"}[5m] |= "x")', f('pod', 'w'))).toBe('rate({app="a"}[5m] | pod="w" |= "x")')
    expect(loki('rate({app="a"} [5m] offset 1h != "x")', f('pod', 'w'))).toBe('rate({app="a"} [5m] offset 1h | pod="w" != "x")')
  })
  it('goes before an unwrap that follows the range, and inside parentheses', () => {
    expect(loki('sum_over_time({app="a"}[5m] | unwrap n)', f('pod', 'w', '!='))).toBe('sum_over_time({app="a"}[5m] | pod!="w" | unwrap n)')
    expect(loki('count_over_time(({app="a"})[5m])', f('pod', 'w', '!='))).toBe('count_over_time(({app="a"} | pod!="w")[5m])')
    expect(loki('({app="a"})', f('pod', 'w'))).toBe('({app="a"} | pod="w")')
  })
  it('keeps {} a selector: a stream label inside and the rest after, or all inside', () => {
    expect(loki('{}', f('namespace'), f('pod', 'w'))).toBe('{namespace="shop"} | pod="w"')
    expect(loki('{}', f('pod', 'w'))).toBe('{pod="w"}')
  })
  it('leaves a variable in braces alone', () => {
    expect(loki('rate({app="a"}[${__range}])', f('pod', 'w'))).toBe('rate({app="a"} | pod="w"[${__range}])')
    expect(injectFilters('loki', 'rate({app="a"}[${__range}])', [f('pod', 'w')])).toBe('rate({app="a",pod="w"}[${__range}])')
  })
  it('stays in the selector when the stream labels are not known', () => {
    expect(injectFilters('loki', '{app="a"}', [f('pod', 'w')])).toBe('{app="a",pod="w"}')
  })
})

describe('a panel reads with what the stores answered', () => {
  const panel = { kind: 'timeseries', queries: [{ refId: 'A', expr: 'up' }, { refId: 'B', expr: 'up', source: 'other' }, { refId: 'C', store: 'loki', expr: 'sum(count_over_time({app="a"}[1m]))' }] } as unknown as Panel
  const ctx: PanelContext = {
    cluster: 'c', fromMs: 0, toMs: 3_600_000, widthPx: 600, scope: { variables: [], fromMs: 0, toMs: 3_600_000 },
    adhoc: [f('k8s_namespace_name'), f('pod', 'w')], logNames: { namespace: 'k8s_namespace_name', pod: 'pod', container: 'container' },
    filterLabels: { metricsLack: new Map([['', new Set(['k8s_namespace_name'])]]), stream: new Map([['', new Set(['k8s_namespace_name'])]]) },
  }
  it('by the store each query names', () => {
    const exprs = panelRequests(panel, ctx).map((r) => (r.kind === 'skipped' ? r.reason : (r as { expr: string }).expr))
    expect(exprs[0]).toBe('up{namespace="shop",pod="w"}')
    expect(exprs[1]).toBe('up{k8s_namespace_name="shop",pod="w"}')
    expect(exprs[2]).toBe('sum(count_over_time({app="a",k8s_namespace_name="shop"} | pod="w"[1m]))')
  })
})

describe('a link from a value takes the filters as the panel does', () => {
  it('writes a filter on no stream label after the selector of the logs link', () => {
    const entries = navEntriesOf({ namespace: 'shop' }, { time: 1_000 } as never, {
      offered: ['loki'], from: 'prometheus', metrics: false, range: { fromMs: 0, toMs: 3_600_000 }, stepMs: 60_000,
      filters: [f('pod', 'w')], filterLabels: { metricsLack: new Map(), stream: new Map([['', new Set(['namespace'])]]) },
    }, 'c')
    const href = String(entries.map((e) => ('href' in e ? e.href : ''))[0])
    expect(new URL(href, 'http://x').searchParams.get('expr')).toBe('{namespace="shop"} | pod="w"')
  })
})

describe('a filter on a name a parser of the query may take out of the line', () => {
  const streams = new Set(['app', 'namespace'])
  const loki = (expr: string, ...filters: ReturnType<typeof f>[]) => injectFilters('loki', expr, filters, undefined, streams)

  it('goes after the last parser', () => {
    expect(loki('{app="a"} | json | status!="w"', f('status', '500'))).toBe('{app="a"} | json | status="500" | status!="w"')
    expect(loki('sum by (status) (count_over_time({app="a"} | json [5m]))', f('status', 'w', '!='))).toBe('sum by (status) (count_over_time({app="a"} | json | status!="w" [5m]))')
    expect(loki('sum_over_time({app="a"}[5m] | logfmt --strict | unwrap duration(d))', f('status', 'w', '!='))).toBe('sum_over_time({app="a"}[5m] | logfmt --strict | status!="w" | unwrap duration(d))')
    expect(loki('{app="a"} | json | line_format "{{.a}} | json"', f('status', '500'))).toBe('{app="a"} | json | status="500" | line_format "{{.a}} | json"')
    expect(loki('{app="a"} |= "| json" | regexp `(?P<s>\\d+)` |= "x"', f('s', '5'))).toBe('{app="a"} |= "| json" | regexp `(?P<s>\\d+)` | s="5" |= "x"')
  })
  it('keeps a namespace, pod or container right after the selector', () => {
    expect(loki('{app="a"} | json | line_format "x"', f('namespace', 's'), f('pod', 'w'), f('status', '500'))).toBe('{app="a",namespace="s"} | pod="w" | json | status="500" | line_format "x"')
  })
})

describe('a pod label that is structured metadata', () => {
  const names = { namespace: 'namespace', pod: '', container: 'container', podMetadata: 'k8s_pod_name' }
  it('is what a pod filter reads, after the selector', () => {
    expect(injectFilters('loki', '{app="a"}', [f('pod', 'w')], names, new Set(['app']))).toBe('{app="a"} | k8s_pod_name="w"')
    // also where the stream labels could not be read: the name is never one of them
    expect(injectFilters('loki', '{app="a"} | json', [f('pod', 'w'), f('team', 't')], names)).toBe('{app="a",team="t"} | k8s_pod_name="w" | json')
    expect(injectFilters('loki', '{app="a"}', [f('k8s_pod_name', 'w')], names)).toBe('{app="a"} | k8s_pod_name="w"')
  })
  it('is the pod of the metrics where their store has no such label', () => {
    expect(logNamesAmong([f('k8s_pod_name'), f('pod')], names)).toEqual(['k8s_pod_name'])
    expect(injectFilters('prometheus', 'up', [f('k8s_pod_name', 'w')], names, new Set(['k8s_pod_name']))).toBe('up{pod="w"}')
  })
  it('is read from the features', () => {
    expect(logNamesOf({ logSearch: { labels: { namespace: 'namespace', pod: '', container: 'container', pod_metadata: 'k8s_pod_name' } } } as never)).toEqual(names)
  })
})
