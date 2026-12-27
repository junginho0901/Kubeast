import { describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender } from '@/testing/fakeHooks'

const state = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./useViewAssist', () => ({ useViewExplain: () => ({ busy: false, explanation: '', failure: '', estimate: null, model: '', run: async () => {}, ...state.value }) }))
vi.mock('./useAnswerId', () => ({ useAnswerId: () => 'a1' }))

import en from '../locales/en.json'
import ko from '../locales/ko.json'
import ViewExplain from './ViewAssist'

// The explanation window says why it holds no text, and that a text was cut.

const ids = (value: Record<string, unknown>) => {
  state.value = value
  const tree = fakeRender(() => ViewExplain({ input: { title: 'T', cluster: 'c1', dashboardId: 'd1' } as never, onClose: () => {} }))
  return elementsOf(tree, (p) => !!p['data-testid']).map((e) => e.props['data-testid'])
}

describe('the explanation window', () => {
  it('says an unreadable answer, a question not asked, and a cut text', () => {
    expect(ids({ unreadable: true })).toContain('view-explain-unreadable')
    expect(ids({ notAsked: ['A'] })).toContain('view-explain-not-asked')
    expect(ids({ explanation: 'x', cut: true })).toEqual(expect.arrayContaining(['view-explain-text', 'view-explain-cut']))
    expect(ids({ cut: true })).toContain('view-explain-cut')
  })
})

describe('the window of a server that read nothing', () => {
  it('shows the reasons the server gave, and says the AI was not asked', () => {
    const shown = ids({ serverNotRead: true, readSummary: { reads: 1, queries: [], notes: ['A: failed (503)'] } })
    expect(shown).toContain('view-explain-server-not-read')
    expect(shown).toContain('view-explain-server-notes')
  })
})

describe('the words for what the server did not read', () => {
  it('speak of numbers, since a panel may have drawn lines, and name lines and trace lists among what is not read', () => {
    for (const [words, numbers, list, variable] of [[en, 'numbers', 'lines or traces', 'variable'], [ko, '숫자', '트레이스 목록', '변수']] as const) {
      expect(words.dashboards.aiDraftView.serverNotRead).toContain(numbers)
      expect(words.dashboards.ai.notReadOther).toContain(list)
      expect(words.dashboards.ai.notReadOther).toContain(variable)
    }
  })
})
