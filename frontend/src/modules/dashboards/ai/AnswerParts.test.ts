import { beforeEach, describe, expect, it, vi } from 'vitest'

// The parts under an AI help answer, drawn: where the numbers were read, the tokens, the marks and the fixed questions.
// None of them asks anything while it is drawn: a mark is sent when its button is pressed, a question opens the chat.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o && !('defaultValue' in o) ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('@/components/ChatExploreLinks', async () => {
  const { createElement } = await import('react')
  return { ExploreLinksOf: ({ call }: { call: { explore_links: { path: string }[] } }) => createElement('a', { href: call.explore_links[0].path, 'data-testid': 'explore-link' }, 'link') }
})
const { sendFeedback, openFloatingChatWith } = vi.hoisted(() => ({ sendFeedback: vi.fn(), openFloatingChatWith: vi.fn() }))
vi.mock('./feedback', async (orig) => ({ ...(await orig<typeof import('./feedback')>()), sendFeedback }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith }))

import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

import { AnswerMarks, EvidenceLines, PanelQuestions, TokenLine } from './AnswerParts'

const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el)

beforeEach(() => { sendFeedback.mockReset(); openFloatingChatWith.mockReset() })

describe('where the numbers were read', () => {
  it('lists each query with its address from the server, and nothing without evidence', () => {
    expect(draw(createElement(EvidenceLines, { evidence: undefined }))).toBe('')
    expect(draw(createElement(EvidenceLines, { evidence: [] }))).toBe('')
    const out = draw(createElement(EvidenceLines, { evidence: [{ ref_id: 'A', store: 'prometheus', query: 'up', path: '/explore?store=prometheus&expr=up&kind=timeseries&from=1&to=2&cluster=c1' }] }))
    expect(out).toContain('data-testid="ai-evidence-line"')
    expect(out).toContain('<code class="font-mono [overflow-wrap:anywhere]">up</code>')
    expect(out).toContain('href="/explore?store=prometheus&amp;expr=up&amp;kind=timeseries&amp;from=1&amp;to=2&amp;cluster=c1"')
  })

  it('puts the icon of the store kind before each line, with the store name as its text', () => {
    const ev = (store: string) => ({ store, query: 'q', path: `/explore?store=${store}` })
    const out = draw(createElement(EvidenceLines, { evidence: [ev('prometheus'), ev('loki'), ev('tempo'), ev('clickhouse'), ev('victorialogs'), ev('victoriatraces')] }))
    expect(out.match(/data-store-kind="(\w+)"/g)).toEqual(['data-store-kind="metrics"', 'data-store-kind="logs"', 'data-store-kind="traces"', 'data-store-kind="other"', 'data-store-kind="logs"', 'data-store-kind="traces"'])
    expect(out).toContain('<span class="sr-only">loki</span>')
  })
})

describe('the tokens of a request', () => {
  it('shows the count made before the request and the provider\'s own once they are in, and nothing with neither', () => {
    expect(draw(createElement(TokenLine, { estimate: null, usage: undefined }))).toBe('')
    const before = draw(createElement(TokenLine, { estimate: 1234, usage: undefined }))
    expect(before).toContain('ai-tokens-estimate')
    expect(before).not.toContain('ai-tokens-actual')
    const after = draw(createElement(TokenLine, { estimate: 1234, usage: { prompt_tokens: 1500, completion_tokens: 40, cached_tokens: 0 }, model: 'm' }))
    expect(after).toContain('ai-tokens-actual')
    expect(after).toContain('aiChat.turnUsage.line')
  })
})

describe('the marks and the questions', () => {
  it('draw buttons and send nothing until one is pressed', () => {
    const out = draw(createElement(AnswerMarks, { surface: 'editor', task: 'explain_panel', cluster: 'c1', dashboardId: 'd', answerId: 'a' }))
    expect(out).toContain('data-testid="ai-mark-up"')
    expect(out).toContain('data-testid="ai-mark-down"')
    expect(out).not.toContain('ai-mark-reasons')
    expect(sendFeedback).not.toHaveBeenCalled()
  })

  it('say where a mark is counted once saved, and why it was not when the server refuses it', async () => {
    const { mount } = await import('../renderTest')
    const m = await mount(createElement(AnswerMarks, { surface: 'explore', task: 'write_query', cluster: 'c1', dashboardId: '', answerId: 'a' }))
    sendFeedback.mockResolvedValueOnce(undefined)
    await m.click(m.find('ai-mark-up'))
    expect(m.text()).toContain('dashboards.ai.feedback.counted')
    sendFeedback.mockRejectedValueOnce({ response: { data: { detail: 'You marked 500 answers in a day' } } })
    await m.click(m.find('ai-mark-down'))
    expect(m.text()).toContain('You marked 500 answers in a day')
    await m.unmount()
  })

  it('offer three fixed questions that go to onAsk with their words and open no chat', () => {
    const onAsk = vi.fn()
    const out = draw(createElement(PanelQuestions, { onAsk }))
    expect(out.match(/data-testid="ai-panel-q-/g)).toHaveLength(3)
    expect(out).not.toContain('ai-panel-q-d')
    expect(onAsk).not.toHaveBeenCalled()
    expect(openFloatingChatWith).not.toHaveBeenCalled()
    expect(sendFeedback).not.toHaveBeenCalled()
  })

  it('give each chip its own words to onAsk when pressed, and open no chat', async () => {
    const { mount } = await import('../renderTest')
    const onAsk = vi.fn()
    const m = await mount(createElement(PanelQuestions, { onAsk }))
    for (const k of ['a', 'b', 'c']) await m.click(m.find(`ai-panel-q-${k}`))
    expect(onAsk.mock.calls.map((c) => c[0])).toEqual(['dashboards.ai.panelQ.a', 'dashboards.ai.panelQ.b', 'dashboards.ai.panelQ.c'])
    expect(openFloatingChatWith).not.toHaveBeenCalled()
    await m.unmount()
  })
})
