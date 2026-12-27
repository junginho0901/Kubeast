import { describe, expect, it, vi } from 'vitest'

import '@/testing/renderTest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o && Object.keys(o).length ? `${key} ${JSON.stringify(o)}` : key) }) }))

import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

import en from '../locales/en.json'
import ko from '../locales/ko.json'
import { AskChoices } from './AskChoices'
import { Notices, type ShownNotice } from './Notices'

const notices = (items: ShownNotice[]) => renderToStaticMarkup(createElement(Notices, { items }))

describe('the notices', () => {
  it('has a region that reads out, empty or not', () => {
    expect(notices([])).toContain('role="status"')
    expect(notices([])).toContain('sr-only')
  })

  it('draws each known one with its values and button, and no unknown one', () => {
    const out = notices([
      { id: 'names_found', args: { names: ['a', 'b'] }, action: { id: 'useNames', run: () => undefined } },
      { id: 'from_a_newer_server' },
    ])
    expect(out).toContain('dashboards.aiFacts.notice.names_found {&quot;names&quot;:&quot;a, b&quot;}')
    expect(out).toContain('dashboards.aiFacts.action.useNames')
    expect(out).toContain('type="button"')
    expect(out).not.toContain('from_a_newer_server')
  })

  it('has words in both languages for every id and button', () => {
    const block = (c: typeof en) => c.dashboards.aiFacts
    expect(Object.keys(block(ko as typeof en).notice)).toEqual(Object.keys(block(en).notice))
    expect(Object.keys(block(ko as typeof en).action)).toEqual(Object.keys(block(en).action))
    for (const id of Object.keys(block(en).notice)) expect(notices([{ id }])).toContain(`ai-notice-${id}`)
  })
})

describe('the questions as choices', () => {
  const draw = (answers: Record<string, string>) => renderToStaticMarkup(createElement(AskChoices, {
    asks: [{ field: 'namespace', question: '' }, { field: 'range', question: 'When?' }, { field: 'metric', question: '' }],
    answers, onChoose: () => undefined, onSubmit: () => undefined, load: async () => ({ items: [] }),
  }))

  it('is a form with a labelled box per question', () => {
    const out = draw({})
    expect(out).toContain('<form')
    expect(out).toContain('role="combobox"')
    expect(out).toContain('dashboards.ai.ask.namespace')
    expect(out).toContain('When?')
    expect(out).toContain('data-testid="ai-ask-metric"')
    expect(out.match(/<label [^>]*for="/g)).toHaveLength(3)
  })

  it('waits for every answer before the button', () => {
    const button = (out: string) => /<button[^>]*data-testid="ai-answer"[^>]*>/.exec(out)?.[0] ?? ''
    expect(button(draw({ namespace: 'shop' }))).toContain('disabled')
    expect(button(draw({ namespace: 'shop', range: 'now-1h', metric: 'up' }))).not.toContain('disabled')
  })
})
