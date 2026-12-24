import { afterEach, describe, expect, it, vi } from 'vitest'

// The draft window in react-dom (renderTest.ts): the past read is made once per press and by nothing else (typing in the
// form reads nothing), an answer from an earlier form is marked old, and "Apply in AI Chat" navigates to /ai-chat with the YAML
// and the one past read as the draft and writes nothing. The read and the navigation are replaced.

const state = vi.hoisted(() => ({ backtest: vi.fn(), chat: vi.fn() }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o && 'count' in o ? `${key}:${o.count}` : key) }) }))
vi.mock('@/components/ModalFrame', () => ({ ModalFrame: (props: { children?: unknown; footer?: unknown }) => createElement('div', null, props.children as never, props.footer as never) }))
vi.mock('react-router-dom', () => ({ useNavigate: () => state.chat }))
vi.mock('./backtest', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), runBacktest: state.backtest }))

import { createElement } from 'react'

import { mount, type Mounted } from '../renderTest'
import RuleDraft from './RuleDraftDialog'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  state.backtest.mockReset()
  state.chat.mockReset()
})

const seed = { expr: 'sum(rate(http_requests_total[5m]))', title: 'API rate', threshold: { op: '>' as const, value: 100 }, from: 'panel' as const }
const answer = { kind: 'ok', result: { rangeSeconds: 86_400, stepSeconds: 87, seriesBreaching: 1, moreSeries: 0, fired: 2, unclear: 0, longestSeconds: 600, episodes: [], ms: 5 } }

const open = async () => {
  mounted = await mount(createElement(RuleDraft, { seed, cluster: 'prod', onClose: () => undefined }))
  return mounted
}

describe('the alert rule draft window', () => {
  it('draws the YAML at once and reads nothing', async () => {
    const m = await open()
    expect(m.find('rule-yaml')?.textContent).toContain('(sum(rate(http_requests_total[5m]))) > 100')
    expect(state.backtest).not.toHaveBeenCalled()
  })

  it('reads once per press, and typing in the form after it reads nothing and marks the answer old', async () => {
    state.backtest.mockResolvedValue(answer)
    const m = await open()
    await m.click(m.find('rule-backtest'))
    await m.settle()
    expect(state.backtest).toHaveBeenCalledTimes(1)
    expect(m.find('rule-backtest-result')?.attributes['data-current']).toBe('yes')
    await m.change(m.find('rule-threshold'), '200')
    await m.settle()
    expect(state.backtest).toHaveBeenCalledTimes(1)
    expect(m.find('rule-backtest-result')?.attributes['data-current']).toBe('no')
    expect(m.find('rule-yaml')?.textContent).toContain(') > 200')
  })

  it('cannot press the read or the hand-off while a field is wrong, and reads nothing', async () => {
    const m = await open()
    await m.change(m.find('rule-threshold'), '')
    expect(m.props(m.find('rule-backtest')).disabled).toBe(true)
    expect(m.props(m.find('rule-to-chat')).disabled).toBe(true)
    await m.click(m.find('rule-backtest'))
    expect(state.backtest).not.toHaveBeenCalled()
    expect(m.find('rule-yaml')?.textContent).toBe('dashboards.alerts.yamlWaiting')
  })

  it('hands the YAML to the chat input, with the past read only while it is the current form, and sends nothing', async () => {
    state.backtest.mockResolvedValue(answer)
    const m = await open()
    await m.click(m.find('rule-backtest'))
    await m.settle()
    await m.click(m.find('rule-to-chat'))
    expect(state.chat).toHaveBeenCalledTimes(1)
    expect(state.chat.mock.calls[0][0]).toBe('/ai-chat')
    expect(state.backtest).toHaveBeenCalledTimes(1)
    const text = String(state.chat.mock.calls[0][1].state.draft)
    expect(text).toContain('```yaml\napiVersion: monitoring.coreos.com/v1\nkind: PrometheusRule')
    expect(text).toContain('dashboards.alerts.btRead')
    expect(text.endsWith('dashboards.alerts.chatAsk (prod)')).toBe(true)
  })

  it('leaves the old read out of the hand-off', async () => {
    state.backtest.mockResolvedValue(answer)
    const m = await open()
    await m.click(m.find('rule-backtest'))
    await m.settle()
    await m.click(m.find('rule-op->='))
    await m.click(m.find('rule-to-chat'))
    expect(String(state.chat.mock.calls[0][1].state.draft)).not.toContain('btRead')
  })

  it('says why a read failed and keeps the form', async () => {
    state.backtest.mockRejectedValue(Object.assign(new Error('x'), { response: { data: { detail: 'bad query' } } }))
    const m = await open()
    await m.click(m.find('rule-backtest'))
    await m.settle()
    expect(m.find('rule-backtest-failed')?.textContent).toContain('dashboards.alerts.btFailed')
    expect(m.find('rule-yaml')?.textContent).toContain('PrometheusRule')
  })

  it('adds the no-data rule to the YAML when it is pressed, and says why it cannot be for a query with a comparison', async () => {
    const m = await open()
    expect(m.find('rule-yaml')?.textContent).not.toContain('NoData')
    expect(m.find('rule-nodata')?.attributes['aria-pressed']).toBe('false')
    await m.click(m.find('rule-nodata'))
    expect(m.find('rule-yaml')?.textContent).toContain('absent(sum(rate(http_requests_total[5m])))')
    await m.click(m.find('rule-nodata'))
    await m.change(m.find('rule-expr'), 'up == 0')
    expect(m.props(m.find('rule-nodata')).disabled).toBe(true)
    expect(m.find('rule-nodata-why')?.textContent).toBe('dashboards.alerts.problem.noData.comparison')
  })

  it('reads the plain query once when the no-data rule is on and shows the no-data line', async () => {
    state.backtest.mockResolvedValue({ kind: 'ok', result: { ...answer.result, noData: { seconds: 600, fired: 1 } } })
    const m = await open()
    await m.click(m.find('rule-nodata'))
    await m.click(m.find('rule-backtest'))
    await m.settle()
    expect(state.backtest).toHaveBeenCalledTimes(1)
    expect(state.backtest.mock.calls[0][0].noData).toBe(true)
    expect(m.find('rule-backtest-result')?.textContent).toContain('dashboards.alerts.btNoData')
  })
})
