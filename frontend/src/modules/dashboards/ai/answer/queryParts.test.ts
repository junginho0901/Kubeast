import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

import { QueryDiff } from './QueryDiff'
import { QueryParts } from './QueryParts'

describe('the parts as drawn', () => {
  it('has the same words in both languages', async () => {
    const [en, ko] = await Promise.all([import('../../locales/en.json'), import('../../locales/ko.json')])
    const keys = (o: object): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v).map((s) => `${k}.${s}`) : [k]))
    expect(keys(ko.default.dashboards.aiParts)).toEqual(keys(en.default.dashboards.aiParts))
  })

  const parts = { what: ['up'], conditions: [], grouping: ['pod'], calc: [{ name: 'sum', args: [] }, { name: 'clamp', args: ['1'] }], window: [], other: [] }

  it('draws a term and its value for each box that holds something', () => {
    const out = renderToStaticMarkup(createElement(QueryParts, { parts }))
    expect(out.match(/<dt/g)).toHaveLength(3)
    expect(out).toContain('<code>up</code>')
    expect(out).toContain('dashboards.aiParts.fn.sum (sum)')
    expect(out).toContain('clamp 1')
    expect(out).not.toContain('ai-query-parts-conditions')
  })

  it('says it could not read the query', () => {
    expect(renderToStaticMarkup(createElement(QueryParts, { parts: null }))).toContain('dashboards.aiParts.unread')
  })

  it('marks changes with ins and del, lines and words for a screen reader, not colour alone', () => {
    const out = renderToStaticMarkup(createElement(QueryDiff, { before: 'sum by (pod) (up)', after: 'sum by (node) (up)' }))
    expect(out).toMatch(/<del class="[^"]*line-through[^"]*"><span class="sr-only">dashboards\.aiParts\.diff\.delStart<\/span>pod/)
    expect(out).toMatch(/<ins class="[^"]*underline[^"]*"><span class="sr-only">dashboards\.aiParts\.diff\.addStart<\/span>node/)
  })

  it('says a new and an unchanged query in words', () => {
    expect(renderToStaticMarkup(createElement(QueryDiff, { before: 'up', after: 'up' }))).toContain('dashboards.aiParts.diff.same')
    expect(renderToStaticMarkup(createElement(QueryDiff, { before: 'up', after: 'sum(rate(x[5m]))' }))).toContain('dashboards.aiParts.diff.new')
  })
})
