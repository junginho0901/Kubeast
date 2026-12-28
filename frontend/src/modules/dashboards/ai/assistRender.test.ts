import { describe, expect, it, vi } from 'vitest'

// The editor's AI panel as drawn: an explanation has under it what the server read for it (the numbers per query, the notes,
// the reads over the limit and those of another store), the folded part included; with no explanation neither shows, as
// after the next press (useAssist.test.ts), and what the server read stands under its explanation only.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))

import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

import { AssistPanel } from './AssistParts'
import type { AssistState } from './useAssist'

const state = (over: Partial<AssistState> = {}): AssistState => ({
  available: true, changes: true, busy: false, say: '', explanation: '', readSummary: undefined, failure: '', held: [], asks: [], answers: {}, tries: 0, dropped: 0,
  run: async () => undefined, choose: () => undefined, answer: async () => undefined, undo: () => undefined, forget: () => undefined, ...over,
} as AssistState)
const html = (a: AssistState) => renderToStaticMarkup(createElement(AssistPanel, { a }))

const summary = {
  reads: 4,
  queries: [{ ref_id: 'A', series_total: 7, series: [{ series: 'pod-x', last: 3, min: 1, max: 9, trend: 'up' }], series_not_told: 0 }],
  notes: ['read B failed'],
  not_read_over_the_limit: ['C'],
  not_read_other_store_or_hidden: ['D'],
}

describe('the explanation and what the server read for it', () => {
  it('S3: draws the explanation with every part of the read under it', () => {
    const out = html(state({ explanation: 'Pod x rises.', readSummary: summary } as Partial<AssistState>))
    expect(out).toContain('Pod x rises.')
    expect(out).toContain('data-testid="ai-read-report"')
    expect(out).toContain('A: 7')
    expect(out).toContain('pod-x 3 (1–9, up)')
    expect(out).toContain('<li>read B failed</li>')
    expect(out).toContain('data-testid="ai-not-read-limit"')
    expect(out).toContain('C')
    expect(out).toContain('data-testid="ai-not-read-other"')
    expect(out).toContain('D')
  })

  it('KP-G5: the numbers the server read come before the explanation, the first 3 lines open and the rest folded', () => {
    const many = { ...summary, queries: ['A', 'B', 'C', 'D'].map((ref_id) => ({ ref_id, series_total: 1, series: [], series_not_told: 0 })) }
    const out = html(state({ explanation: 'Pod x rises.', readSummary: many } as Partial<AssistState>))
    expect(out.indexOf('ai-read-numbers')).toBeGreaterThan(-1)
    expect(out.indexOf('ai-read-numbers')).toBeLessThan(out.indexOf('ai-explanation'))
    const open = out.slice(out.indexOf('ai-read-numbers'), out.indexOf('ai-read-more'))
    expect(open).toContain('A: 1')
    expect(open).toContain('C: 1')
    expect(open).not.toContain('D: 1')
    expect(out.slice(out.indexOf('ai-read-more'))).toContain('D: 1')
  })

  it('KP-G5: the facts the server worked out stand before the other numbers and the explanation', () => {
    const facts = [{ name: 'availability', value: 99.95, unit: '%' }, { name: 'burn_rate', value: 0.5, unit: 'x' }]
    const out = html(state({ explanation: 'Fine.', readSummary: { ...summary, facts } } as Partial<AssistState>))
    expect(out).toContain('data-testid="ai-read-facts"')
    expect(out).toContain('99.95 %')
    expect(out.indexOf('ai-read-facts')).toBeLessThan(out.indexOf('ai-read-numbers'))
    expect(out.indexOf('ai-read-facts')).toBeLessThan(out.indexOf('ai-explanation'))
    expect(html(state({ explanation: 'Fine.', readSummary: summary } as Partial<AssistState>))).not.toContain('ai-read-facts')
  })

  it('S3: a read with nothing said of it is drawn with why it failed; with no read, nothing', () => {
    const out = html(state({ explanation: '', readSummary: { reads: 1, queries: [], notes: ['A: forbidden (403)'] } } as unknown as Partial<AssistState>))
    expect(out).not.toContain('ai-explanation')
    expect(out).toContain('ai-read-notes')
    expect(out).toContain('A: forbidden (403)')
    expect(html(state({ explanation: '' }))).not.toContain('ai-read-report')
  })

  it('3-10: offers "before the AI" only while the AI has a change of its own held, and says the draft is not changed while it shows', () => {
    const held = [{ key: 'unit', before: '', after: 'bytes' }]
    const draft = {} as never
    const draw = (a: AssistState, seeBefore: boolean) => renderToStaticMarkup(createElement(AssistPanel, { a, seeBefore, onSeeBefore: () => undefined }))
    expect(draw(state({ held }), false)).not.toContain('ai-see-before')
    expect(draw(state({ held, original: draft }), false)).toContain('data-testid="ai-see-before"')
    expect(draw(state({ held, original: draft }), false)).not.toContain('ai-before-note')
    expect(draw(state({ held, original: draft }), true)).toContain('data-testid="ai-before-note"')
  })

  it('W-46: the fixed questions show with no model call, the evidence only with an explanation, the marks only after an answer was made', () => {
    expect(html(state())).toContain('data-testid="ai-panel-questions"')
    expect(html(state())).not.toContain('ai-panel-q-d')
    expect(html(state({ explanation: 'x', answered: 'explain_panel' } as Partial<AssistState>))).toContain('data-testid="ai-marks"')
    expect(html(state({ explanation: 'x' }))).not.toContain('ai-marks')
    expect(html(state({ explanation: '', answered: 'adjust' } as Partial<AssistState>))).not.toContain('ai-marks')
    expect(html(state({ available: false }))).toBe('')
  })

  it('S3: an explanation with no read behind it draws no report', () => {
    expect(html(state({ explanation: 'Pod x rises.' }))).not.toContain('ai-read-report')
  })
})

describe('the two ways of writing a query', () => {
  const draw = (queries: { refId: string; expr?: string }[], over: Partial<AssistState> = {}) => renderToStaticMarkup(createElement(AssistPanel, { a: state(over), queries }))

  it('offers a new query and a refinement of one that is there, and one button where there is none', () => {
    const two = draw([{ refId: 'A', expr: 'up' }])
    expect(two).toContain('dashboards.explore.ai.writeNew')
    expect(two).toContain('data-testid="ai-refine"')
    for (const one of [[{ refId: 'A', expr: '' }], [{ refId: 'A', expr: 'up' }, { refId: 'B', expr: 'up' }]]) {
      const out = draw(one)
      expect(out).toContain('dashboards.ai.writeQuery')
      expect(out).not.toContain('data-testid="ai-refine"')
    }
  })

  it('draws the card of the query the AI wrote, under the words that asked for it', () => {
    const out = draw([{ refId: 'A', expr: 'sum(up)' }], { card: { ref: 'A', store: 'prometheus', query: 'sum(up)', before: 'up', said: 'all up', meta: {}, n: 1 } })
    expect(out).toContain('dashboards.explore.ai.youAsked {&quot;words&quot;:&quot;all up&quot;')
    expect(out).toContain('data-testid="ai-card"')
    expect(out).toContain('data-testid="ai-query-diff"')
  })
})
