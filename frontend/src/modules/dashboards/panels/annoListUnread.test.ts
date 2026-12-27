import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { renderToStaticMarkup } from '@/testing/renderMarkup'

const answer = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { parts?: string }) => (o?.parts ? `${key} ${o.parts}` : key) }) }))
vi.mock('../strings', () => ({}))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: answer.data, isLoading: false, error: null }) }))

import AnnoListPanel from './AnnoListPanel'

describe('an annotations list some namespaces did not answer', () => {
  it('says so where it would say nothing happened', () => {
    answer.data = { events: [], rollout_history: [], summary: { not_read_in: { events: 'team-b: forbidden' } } }
    const html = renderToStaticMarkup(createElement(AnnoListPanel, { panel: { kind: 'annolist' }, cluster: 'c', fromMs: 0, toMs: 1, active: true } as never))
    expect(html).toContain('team-b: forbidden')
    expect(html).not.toContain('dashboards.lists.annotations.none')
  })
})
