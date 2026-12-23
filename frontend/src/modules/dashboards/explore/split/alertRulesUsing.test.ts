import { describe, expect, it } from 'vitest'

import { mayAskRules, rulesUsing } from './alertRulesUsing'
import { orderBySeries, seriesCountsOf } from '../../seriesCounts'
import type { RuleRow } from '../../alerts/rules/rulesModel'

const rule = (name: string, query: string, group = 'g'): RuleRow => ({ key: name, group, name, query, forSeconds: 0, state: 'inactive', health: 'ok', lastError: '', firing: 0, pending: 0 })

describe('rulesUsing (9-20)', () => {
  const rows = [
    rule('HighRestarts', 'increase(kube_pod_container_status_restarts_total[1h]) > 3'),
    rule('Down', 'up == 0'),
    rule('GroupDown', 'group_up == 0'),
  ]

  it('finds the rules that read a metric the expression reads, by whole name', () => {
    expect(rulesUsing(rows, 'sum(rate(kube_pod_container_status_restarts_total[5m]))').map((r) => r.name)).toEqual(['HighRestarts'])
    expect(rulesUsing(rows, 'up').map((r) => r.name)).toEqual(['Down'])
    expect(rulesUsing(rows, '1 + 1')).toEqual([])
    // a name inside a label value is no read of that metric (Y-9)
    expect(rulesUsing([rule('Probe', 'probe_success{job="up"} == 0')], 'up')).toEqual([])
    expect(rulesUsing([rule('Probe', 'probe_success{job="up"} == 0')], 'probe_success').map((r) => r.name)).toEqual(['Probe'])
    // nor is a function's text argument or a matching list (G'-6)
    expect(rulesUsing([rule('Relabel', 'label_replace(probe_success == 0, "service", "up", "", "")')], 'up')).toEqual([])
    expect(rulesUsing([rule('Join', 'probe_success * on(up) group_left(up) other_metric')], 'up')).toEqual([])
    expect(rulesUsing([rule('Join', 'probe_success * on(instance) group_left other_metric')], 'other_metric').map((r) => r.name)).toEqual(['Join'])
  })

  it('asks only for a Prometheus query of a cluster whose grant is not limited to namespaces', () => {
    expect(mayAskRules('prometheus', 'up', 'c1', false)).toBe(true)
    expect(mayAskRules('prometheus', 'up', 'c1', true)).toBe(false)
    expect(mayAskRules('loki', '{a="b"}', 'c1', false)).toBe(false)
    expect(mayAskRules('prometheus', '  ', 'c1', false)).toBe(false)
  })
})

describe('the series counts one person read (Y-8)', () => {
  it('are forgotten when the session changes', async () => {
    const { rememberSeriesCounts, heldSeriesCounts } = await import('../../seriesCounts')
    const { resetSessionState } = await import('@/services/auth')
    rememberSeriesCounts('c1', { status: { series: 9, label_pairs: 1, series_by_metric: [{ name: 'a', value: 5 }], values_by_label: [], memory_by_label: [] } })
    expect(heldSeriesCounts('c1').size).toBe(1)
    resetSessionState()
    expect(heldSeriesCounts('c1').size).toBe(0)
  })
})

describe('orderBySeries (9-20)', () => {
  const items = [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }]

  it('puts the counted metrics first, the heaviest first, and keeps the rest in order', () => {
    const counts = seriesCountsOf({ status: { series: 9, label_pairs: 1, series_by_metric: [{ name: 'c', value: 5 }, { name: 'b', value: 50 }], values_by_label: [], memory_by_label: [] } })
    expect(orderBySeries(items, counts).map((m) => m.name)).toEqual(['b', 'c', 'a', 'd'])
  })

  it('leaves the order as it came without counts', () => {
    expect(orderBySeries(items, undefined).map((m) => m.name)).toEqual(['a', 'b', 'c', 'd'])
    expect(orderBySeries(items, seriesCountsOf(null)).map((m) => m.name)).toEqual(['a', 'b', 'c', 'd'])
  })
})
