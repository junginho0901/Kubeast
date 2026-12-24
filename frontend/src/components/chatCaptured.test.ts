import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o && 'time' in o ? `${key} ${o.time}` : key) }) }))
const access = vi.hoisted(() => ({ on: true, grants: ['resource.dashboard.read', 'resource.pod.read'] }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ known: true, names: access.on ? ['dashboards'] : [] }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: (p: string) => access.grants.includes(p), namespacesOn: () => null }) }))

import { ChatCalls, ChatCharts } from './ChatChart'
import { ChatChartActionsContext } from '@/contexts/ChatChartActionsContext'
import type { ChatChartAction } from '@/modules/contract'

// A reopened answer: its graphs and reads say when they were captured and that the value is the stored one, and a read
// that is no graph is drawn from its saved result — all only while a module has actions (the module is on) and the
// person may still open the call's link; a console without the module draws the answer as before.

const FROM = Date.parse('2026-12-04T00:00:00Z')
const logs = {
  function: 'loki_query', args: { logql: '{a="b"}' }, result: JSON.stringify({ kind: 'log', lines: [{ ts: 't1', line: 'boom' }] }),
  explore_links: [{ store: 'loki', query: '{a="b"}', namespace: '', cluster: 'kind-a', path: `/explore?store=loki&expr=x&kind=logs&from=${FROM}&to=${FROM + 3_600_000}&cluster=kind-a` }],
}
const chart = { title: 'CPU', unit: '', promql: 'up', start: '2026-12-04T00:00:00Z', end: '2026-12-04T01:00:00Z', series: [{ label: 'a', points: [[1, 2]] }] }
const prom = { function: 'prometheus_query', args: { promql: 'up', chart: true }, result: '', chart }
const action: ChatChartAction = { id: 'x', order: 1, action: (() => createElement('i', { 'data-testid': 'act' })) as unknown as ChatChartAction['action'] }
const draw = (node: ReturnType<typeof createElement>, actions: ChatChartAction[] | null) =>
  renderToStaticMarkup(actions ? createElement(ChatChartActionsContext.Provider, { value: actions }, node) : node)
const AT = '2026-12-04T09:30:00Z'

describe('a reopened answer', () => {
  it('marks a graph captured with its time and as the stored value, with the module on', () => {
    const html = draw(createElement(ChatCharts, { toolCalls: [prom], capturedAt: AT }), [action])
    expect(html).toContain('data-testid="chat-captured"')
    expect(html).toContain('aiChat.chart.captured 2026-12-0')
  })
  it('marks nothing for a streaming answer (no saved time) and nothing with no module action', () => {
    expect(draw(createElement(ChatCharts, { toolCalls: [prom] }), [action])).not.toContain('chat-captured')
    const plain = draw(createElement(ChatCharts, { toolCalls: [prom] }), null)
    expect(draw(createElement(ChatCharts, { toolCalls: [prom], capturedAt: AT }), null)).toBe(plain)
    expect(draw(createElement(ChatCharts, { toolCalls: [prom], capturedAt: AT }), [])).toBe(plain)
  })
  it('draws a log read from its saved result, with its mark and the actions, and nothing while no module has an action', () => {
    const html = draw(createElement(ChatCalls, { toolCalls: [logs], capturedAt: AT }), [action])
    expect(html).toContain('data-testid="chat-call"')
    expect(html).toContain('boom')
    expect(html).toContain('data-testid="act"')
    expect(html).toContain('data-testid="chat-captured"')
    expect(draw(createElement(ChatCalls, { toolCalls: [logs], capturedAt: AT }), [])).toBe('')
    expect(draw(createElement(ChatCalls, { toolCalls: [logs], capturedAt: AT }), null)).toBe('')
  })
  it('draws no read card for a person who may no longer open its link, or when the module went off', () => {
    access.grants = ['resource.dashboard.read']
    expect(draw(createElement(ChatCalls, { toolCalls: [logs], capturedAt: AT }), [action])).not.toContain('chat-call"')
    access.grants = ['resource.dashboard.read', 'resource.pod.read']
    access.on = false
    expect(draw(createElement(ChatCalls, { toolCalls: [logs], capturedAt: AT }), [action])).not.toContain('chat-call"')
    access.on = true
  })
  it('leaves a graph out of the read cards (it has its own)', () => {
    expect(draw(createElement(ChatCalls, { toolCalls: [prom], capturedAt: AT }), [action])).toBe('')
  })
})
