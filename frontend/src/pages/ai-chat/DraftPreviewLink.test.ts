import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ modules: { names: ['console', 'dashboards'], known: true } as { names: string[]; known: boolean }, reads: true }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }) }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => state.modules }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: (perm: string) => state.reads && perm === 'resource.dashboard.read' }) }))

import { DraftPreviewLink } from './DraftPreviewLink'

const draw = (over: Partial<{ tool: string; status: string; cluster: string }> = {}) =>
  renderToStaticMarkup(createElement(DraftPreviewLink, { approvalId: 'ap 1', tool: 'dashboards_create', status: 'pending', cluster: 'c1', ...over }))

beforeEach(() => {
  state.modules = { names: ['console', 'dashboards'], known: true }
  state.reads = true
})

describe('the Preview link of an AI dashboard draft', () => {
  it('opens the draft in a new window from a waiting card while the module is on and dashboards are readable', () => {
    const html = draw()
    expect(html).toContain('data-testid="approval-preview"')
    expect(html).toContain('href="/dashboards/preview/ap%201"')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('is not drawn with the module off, its list not yet an answer, no read grant, another tool or a decided card', () => {
    state.modules = { names: ['console'], known: true }
    expect(draw()).toBe('')
    state.modules = { names: ['dashboards'], known: false }
    expect(draw()).toBe('')
    state.modules = { names: ['dashboards'], known: true }
    state.reads = false
    expect(draw()).toBe('')
    state.reads = true
    expect(draw({ tool: 'dashboards_patch' })).toBe('')
    expect(draw({ status: 'executed' })).toBe('')
  })
})
