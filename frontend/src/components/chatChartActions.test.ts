import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { ChatCharts } from './ChatChart'
import { ChatChartActionsContext } from '@/contexts/ChatChartActionsContext'
import { ChatSessionClusterContext } from '@/contexts/ChatSessionClusterContext'
import type { ChatChartAction } from '@/modules/contract'
import type { ChatChartData, ChatChartQuery } from '@/utils/chatChart'

// The modules' actions under a chat answer's graph (modules/registry chatChartActions, given by the layout): drawn
// only under a graph whose query is known, with that query, and not at all while no module on has one — then a graph
// is drawn as it was before them.

const seen: { id: string; query: ChatChartQuery; sessionCluster: string | null }[] = []
const fakeAction = (id: string, order: number): ChatChartAction => ({
  id,
  order,
  action: (({ query, sessionCluster }: { query: ChatChartQuery; sessionCluster: string | null }) => {
    seen.push({ id, query, sessionCluster })
    return createElement('button', { type: 'button', 'data-testid': `action-${id}` }, query.expr)
  }) as unknown as ChatChartAction['action'],
})

const chart = (over: Partial<ChatChartData> = {}): ChatChartData => ({
  title: 'Memory',
  unit: 'bytes',
  promql: 'sum(container_memory_working_set_bytes)',
  start: '2026-12-04T00:00:00Z',
  end: '2026-12-04T01:00:00Z',
  step_seconds: 30,
  common_labels: {},
  series: [{ label: 'pod=web', points: [[1, 10], [2, 20]] }],
  hidden_series: 0,
  truncated: false,
  ...over,
})
const promCall = (c = chart()) => ({ function: 'prometheus_query', args: { promql: c.promql, chart: true }, result: '', chart: c })
const lokiCall = (c = chart({ title: 'Errors', promql: 'sum(count_over_time({k8s_namespace_name="shop"} |= "error" [5m]))' })) =>
  ({ function: 'loki_query', args: { logql: c.promql, chart: true }, result: '', chart: c })

const draw = (toolCalls: unknown[], actions?: ChatChartAction[]) => {
  const charts = createElement(ChatCharts, { toolCalls })
  return renderToStaticMarkup(actions ? createElement(ChatChartActionsContext.Provider, { value: actions }, charts) : charts)
}
const count = (html: string, text: string) => html.split(text).length - 1

beforeEach(() => {
  seen.length = 0
})

describe("the actions under a chat answer's graph", () => {
  it('are drawn under a graph of a known query, in the order given, each with that query', () => {
    const html = draw([promCall()], [fakeAction('a', 10), fakeAction('b', 20)])
    expect(count(html, 'data-testid="action-a"')).toBe(1)
    expect(html.indexOf('data-testid="action-a"')).toBeLessThan(html.indexOf('data-testid="action-b"'))
    expect(html.indexOf('data-testid="chat-chart-enlarge"')).toBeLessThan(html.indexOf('data-testid="action-a"'))
    expect(seen.map((s) => s.id)).toEqual(['a', 'b'])
    expect(seen[0].query).toEqual({
      store: 'prometheus', expr: 'sum(container_memory_working_set_bytes)', title: 'Memory', unit: 'bytes', range: { from: 'now-1h', to: 'now' },
    })
  })

  it('are not drawn under a graph whose query is not known: a log graph, or one with no call that ran it', () => {
    const html = draw([lokiCall(), { chart: chart({ title: 'Typed', promql: 'up' }) }, promCall()], [fakeAction('a', 10)])
    expect(count(html, 'data-testid="chat-chart"')).toBe(3)
    expect(count(html, 'data-testid="action-a"')).toBe(1)
    expect(seen.map((s) => s.query.expr)).toEqual(['sum(container_memory_working_set_bytes)'])
  })

  it("each get the cluster the chat's conversation was started on, and null where the chat gives none", () => {
    renderToStaticMarkup(createElement(ChatSessionClusterContext.Provider, { value: 'kind-b' },
      createElement(ChatChartActionsContext.Provider, { value: [fakeAction('a', 10)] }, createElement(ChatCharts, { toolCalls: [promCall()] }))))
    draw([promCall()], [fakeAction('a', 10)])
    expect(seen.map((s) => s.sessionCluster)).toEqual(['kind-b', null])
  })

  it('leave a graph as it was drawn before them while no module on has one', () => {
    const calls = [promCall(), lokiCall()]
    const none = draw(calls)
    expect(draw(calls, [])).toBe(none)
    expect(none).not.toContain('data-testid="action-')
    expect(seen).toEqual([])
  })
})
