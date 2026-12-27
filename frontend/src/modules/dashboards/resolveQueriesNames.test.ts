import { describe, expect, it } from 'vitest'

import { resolveQueries } from './ai/resolveQueries'
import type { Panel } from './model'

describe('the queries an explanation reads', () => {
  it('are written as the panel sends them, a log and a trace query too', () => {
    const queries = [{ refId: 'A', expr: 'up' }, { refId: 'B', store: 'loki', expr: 'sum(count_over_time({app="$app"}[$__range]))' }, { refId: 'C', store: 'tempo', expr: '{ resource.service.name = "$app" } | rate()' }]
    const out = resolveQueries({ kind: 'timeseries', queries } as unknown as Panel, {
      cluster: 'c', fromMs: 0, toMs: 3_600_000,
      scope: { variables: [{ name: 'app', value: ['a'], options: [{ value: 'a', text: 'a' }] }], fromMs: 0, toMs: 3_600_000 } as never,
      adhoc: [{ key: 'ns_of_app', operator: '=', value: 'v' }], filterLabels: { metricsLack: new Map(), stream: new Map([['', new Set(['app'])]]) },
    }, queries as never)
    expect(out.map((q) => q.expr)).toEqual(['up{ns_of_app="v"}', 'sum(count_over_time({app="a"} | ns_of_app="v"[3600s]))', '{ resource.service.name = "a" } | rate()'])
  })
  it('are written for VictoriaLogs where the screen says the store is that', () => {
    const queries = [{ refId: 'A', store: 'victorialogs', expr: 'app:$ns | stats count()' }]
    const out = resolveQueries({ kind: 'stat', queries } as unknown as Panel, {
      cluster: 'c', fromMs: 0, toMs: 3_600_000, logStore: 'victorialogs',
      scope: { variables: [{ name: 'ns', value: ['web'], options: [{ value: 'web', text: 'web' }] }], fromMs: 0, toMs: 3_600_000 } as never,
    }, queries as never)
    expect(out[0].expr).not.toContain('$')
    expect(out[0].expr).toContain('web')
  })
})
