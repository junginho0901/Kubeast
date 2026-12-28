import { describe, expect, it } from 'vitest'
import { callQueryOf, chartQueryOf, type ChatChartData } from './chatChart'
import { toolNameNow } from './savedToolNames'

// A conversation saved before the tools were renamed keeps the old names in its calls: its graphs and links read as before.
const FROM = Date.parse('2026-12-04T00:00:00Z')
const link = (store: string, query: string) => ({
  store, query, namespace: '', cluster: 'kind-a',
  path: `/explore?store=${store}&expr=${encodeURIComponent(query)}&from=${FROM}&to=${FROM + 3_600_000}&cluster=kind-a`,
})

describe('a call saved under an old tool name', () => {
  it('is the query it was, for a metrics graph and for log lines', () => {
    const chart = { title: 'CPU', unit: 'cores', promql: 'up', start: '2026-12-04T00:00:00Z', end: '2026-12-04T01:00:00Z', series: [] } as unknown as ChatChartData
    expect(chartQueryOf({ function: 'prometheus_query', args: { promql: 'up', chart: true }, result: '', chart })).toMatchObject({ store: 'prometheus', expr: 'up' })
    const logs = { function: 'loki_query', args: { logql: '{a="b"}' }, result: JSON.stringify({ kind: 'log', lines: [] }), explore_links: [link('loki', '{a="b"}')] }
    expect(callQueryOf(logs)).toMatchObject({ store: 'loki', kind: 'logs' })
  })

  it('is called by its new name, and any other name by its own', () => {
    expect(['prometheus_metrics', 'loki_patterns', 'traces_get', 'constructor', undefined].map(toolNameNow)).toEqual(['metrics_names', 'logs_patterns', 'traces_get', 'constructor', undefined])
  })
})
