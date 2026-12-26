import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import OverviewTab from './tabs/OverviewTab'
import RevisionDetailModal from './modals/RevisionDetailModal'

// The window of an earlier revision showed "None" for a diff and for values it could not read, which reads as "nothing
// differs" just before a rollback; the overview counted 0 objects and 0 images it had not read.

const start: { tab: 'manifest' | 'diff' } = { tab: 'manifest' }
vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: (initial: unknown) => real.useState(initial === 'manifest' ? start.tab : initial) }
})
const told: unknown[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (layer: unknown) => { if (layer) told.push(layer) } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: ({ children }: { children: unknown }) => children }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const failed = { response: { status: 404, data: { detail: 'release: not found' } }, message: 'Request failed with status code 404' }
function draw(el: ReturnType<typeof createElement>, keys: unknown[][]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  for (const queryKey of keys) {
    const q = qc.getQueryCache().build(qc, { queryKey })
    q.setState({ ...q.state, status: 'error', error: failed as unknown as Error, errorUpdatedAt: 1, errorUpdateCount: 1 })
  }
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, el)))
}
const modal = () => createElement(RevisionDetailModal, { namespace: 'ns', name: 'r', revision: 1, currentRevision: 2, onClose: () => {} })

describe('a Helm revision that could not be read', () => {
  it('says so in a section, not "None"', () => {
    start.tab = 'manifest'
    const html = draw(modal(), [['helm-revision-section', 'ns', 'r', 1, 'manifest']])
    expect(html).toContain('data-testid="helm-section-failed"')
    expect(html).toContain('release: not found')
    expect(html).not.toContain('>None<')
  })

  it('says so in the diff, not "None"', () => {
    start.tab = 'diff'
    const html = draw(modal(), [['helm-revision-diff', 'ns', 'r', 1, 2]])
    expect(html).toContain('data-testid="helm-section-failed"')
    expect(html).not.toContain('>None<')
  })

  it('tells the chat why, in the section and in the diff', () => {
    for (const [tab, key, field] of [['manifest', ['helm-revision-section', 'ns', 'r', 1, 'manifest'], 'manifest_failed'], ['diff', ['helm-revision-diff', 'ns', 'r', 1, 2], 'diff_failed']] as const) {
      start.tab = tab
      told.length = 0
      draw(modal(), [[...key]])
      expect(told).toEqual([expect.objectContaining({ data: expect.objectContaining({ [field]: { status: 404, reason: expect.stringContaining('release: not found') } }) })])
    }
  })

  it('tells the chat no failure for a revision that was read, empty as it may be', () => {
    for (const [tab, key, data] of [['manifest', ['helm-revision-section', 'ns', 'r', 1, 'manifest'], { content: '' }], ['diff', ['helm-revision-diff', 'ns', 'r', 1, 2], { diff: '' }]] as const) {
      start.tab = tab
      told.length = 0
      const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
      qc.setQueryData([...key], data)
      renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, modal())))
      expect(told).toHaveLength(1)
      expect(JSON.stringify(told)).not.toMatch(/_failed|_refused|could not be read/)
    }
  })

  it('counts "-" for what the overview could not read', () => {
    const detail = { namespace: 'ns', name: 'r', chart: 'c', chartVersion: '1', appVersion: '1', revision: 2, status: 'deployed', updated: '', description: 'd' }
    const html = draw(createElement(OverviewTab, { detail: detail as never }), [['helm-resources', 'ns', 'r'], ['helm-images', 'ns', 'r']])
    expect(html).not.toMatch(/tabular-nums[^>]*>0</)
    expect([...html.matchAll(/tabular-nums[^>]*>-</g)]).toHaveLength(2)
  })
})
