import { beforeEach, describe, expect, it, vi } from 'vitest'

const access = vi.hoisted(() => ({ explain: true }))
const calls = vi.hoisted(() => ({ cluster: '' }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./useViewAssist', () => ({ useViewAssistAccess: (cluster: string) => { calls.cluster = cluster; return { explain: access.explain, fix: access.explain } } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/services/api/client', () => ({ client: { post: vi.fn() } }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))

import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

import AskNote, { AskNoteScope } from './AskNote'

// The button of a one-button AI help: nothing at all while the AI is off or the grants are not held (the button is hidden,
// not greyed), and drawn on rest without asking anything.

const draw = (scope?: string) => {
  const button = createElement(AskNote, { request: () => ({ task: 'suggest_title' as const, note: {} }), label: 'Suggest', testId: 'ask' })
  return renderToStaticMarkup(scope ? createElement(AskNoteScope, { cluster: scope, children: button }) : button)
}

beforeEach(() => { access.explain = true; calls.cluster = '' })

describe('the AI button over a note', () => {
  it('is drawn with the AI on and the grants held, and asks nothing on its own', () => {
    const html = draw()
    expect(html).toContain('data-testid="ask"')
    expect(html).toContain('Suggest')
    expect(html).not.toContain('role="status"')
    expect(html).not.toContain('role="alert"')
  })

  it('is not drawn at all with the AI off or a grant missing', () => {
    access.explain = false
    expect(draw()).toBe('')
  })

  it('works on the cluster of the editor or view it sits in, else the one chosen in the header', () => {
    // the header chooses c1, the dashboard is of c2: the grant is asked on c2, the cluster the panels read
    draw('c2')
    expect(calls.cluster).toBe('c2')
    draw()
    expect(calls.cluster).toBe('c1')
  })
  // what the dashboard view sets as the scope is run in ../askNoteScopeView.test.ts
})
