import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { formatTime } from '@/utils/time'
import HelmReleaseDetailPage from './ReleaseDetail'
import SectionTab from './tabs/SectionTab'

// A release or one of its texts that could not be read or was refused: the page says why, and the floating chat is told the same.

const tabState = { tab: 'overview' }
vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return { ...real, useState: (initial: unknown) => real.useState(initial === 'overview' ? tabState.tab : initial) }
})
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/services/useHelmWatchList', () => ({ useHelmWatchList: () => {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/components/monaco/CodeEditor', () => ({ default: () => null }))
type Layer = { summary?: string; data?: Record<string, any> }
const chat: { current: Layer | null } = { current: null }
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: (Layer & { source?: string }) | null) => { if (input && (input.source ?? 'base') === 'base') chat.current = input } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { chat.current = null; tabState.tab = 'overview' })

const release = { name: 'kps', namespace: 'monitoring', revision: 3, status: 'deployed', chart: 'kps', chartVersion: '1', appVersion: '1' }
const failQuery = (qc: QueryClient, key: unknown[], status: number, detail: string) => {
  const q = qc.getQueryCache().build(qc, { queryKey: key })
  q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status, data: { detail } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
const page = (qc: QueryClient, el: unknown = createElement(HelmReleaseDetailPage)) => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/helm/releases/monitoring/kps'] },
  createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc },
    createElement(Routes, null, createElement(Route, { path: '/helm/releases/:namespace/:name', element: el as never }))))))

describe('Helm release read failure', () => {
  it('a release that could not be read says failed with its reason, on the page and to the chat', () => {
    const qc = client()
    failQuery(qc, ['helm-release', 'monitoring', 'kps'], 500, 'release storage down')
    expect(page(qc)).toContain('helm-release-loadFailed')
    expect(chat.current?.summary).toContain('could not be read')
    expect(chat.current?.data).toMatchObject({ failed: { status: 500, reason: 'release storage down' } })
  })

  it('a refusal says refused', () => {
    const qc = client()
    failQuery(qc, ['helm-release', 'monitoring', 'kps'], 403, 'secrets is forbidden')
    expect(page(qc)).toContain('helm-release-forbidden')
    expect(chat.current?.data).toMatchObject({ refused: 'secrets is forbidden' })
  })

  it('a values text that could not be read says so on its tab and to the chat, never an empty text', () => {
    tabState.tab = 'manifest'
    const qc = client()
    qc.setQueryData(['helm-release', 'monitoring', 'kps'], release)
    failQuery(qc, ['helm-section', 'monitoring', 'kps', 'manifest'], 500, 'manifest too large')
    const html = page(qc)
    expect(html).toContain('helm-section-failed')
    expect(html).toContain('Could not read the manifest: manifest too large')
    expect(chat.current?.data?.manifest_failed).toEqual({ status: 500, reason: 'manifest too large' })
    expect(chat.current?.data?.manifest_text).toBeUndefined()
  })

  it('a refused notes text says refused on the tab', () => {
    const qc = client()
    failQuery(qc, ['helm-section', 'monitoring', 'kps', 'notes'], 403, 'no')
    const html = page(qc, createElement(SectionTab, { namespace: 'monitoring', name: 'kps', section: 'notes' }))
    expect(html).toContain('helm-section-refused')
    expect(html).toContain('You may not read the notes: no')
  })
  const heldThenFailed = (status: number) => {
    const qc = client()
    qc.setQueryData(['helm-release', 'monitoring', 'kps'], release)
    failQuery(qc, ['helm-release', 'monitoring', 'kps'], status, 'gone')
    return qc
  }

  it('a release found gone on a read again is told as not found on the page and to the chat, never as deployed', () => {
    const html = page(heldThenFailed(404))
    expect(html).toContain('helm-release-notFound')
    expect(chat.current?.summary).toContain('not found')
    expect(chat.current?.data).toMatchObject({ not_found: true })
  })

  it.each([['nothing held', false], ['a release held', true]])('a cluster that is gone is not told as no release, with %s', (_, held) => {
    const qc = client()
    if (held) qc.setQueryData(['helm-release', 'monitoring', 'kps'], release)
    failQuery(qc, ['helm-release', 'monitoring', 'kps'], 404, 'cluster not found')
    const html = page(qc)
    expect(html).toContain('helm-release-loadFailed')
    expect(html).not.toContain('helm-release-notFound')
    expect(chat.current?.summary).toContain('could not be read')
    expect(chat.current?.data?.not_found).toBeUndefined()
  })

  it('another failure on a read again keeps the release, with a failure line, and the chat holds the release', () => {
    const html = page(heldThenFailed(502))
    expect(html).not.toContain('helm-release-loadFailed')
    expect(html).toContain('refresh-failed')
    expect(chat.current?.summary).toContain('rev 3')
  })

  it('says what is below is the rev read before, when it was read, and offers to read again', () => {
    const qc = heldThenFailed(502)
    const q = qc.getQueryCache().find({ queryKey: ['helm-release', 'monitoring', 'kps'] })!
    q.setState({ ...q.state, dataUpdatedAt: Date.parse('2026-12-01T09:00:00Z') })
    const html = page(qc)
    // only the header and Overview are of that reading: the other tabs read on their own and may hold a later rev
    expect(html).toContain(`The header and Overview show rev 3 as read at ${formatTime('2026-12-01T09:00:00Z')}; the other tabs are read on their own.`)
    expect(html).toMatch(/data-testid="refresh-failed-retry"[^>]*>Retry</)
    expect(chat.current?.summary).toContain("the release's own fields are old, read at 2026-12-01T09:00:00.000Z")
    expect(chat.current?.data?.shown_from).toEqual({ read_at: '2026-12-01T09:00:00.000Z', revision: 3, read_again_failed: true })
  })

  it('says nothing of an older reading while the release is read fine', () => {
    const qc = client()
    qc.setQueryData(['helm-release', 'monitoring', 'kps'], release)
    const html = page(qc)
    expect(html).not.toContain('as read at')
    expect(chat.current?.data?.shown_from).toBeUndefined()
  })
})

// The release held is rev 3; an upgrade has made rev 4 and the read again of the release failed. A rollback offered on
// the wrong row would undo the upgrade or hide the revision to go back to.
describe('the History tab while the release could not be read again', () => {
  const rev = (revision: number) => ({ revision, status: revision === 4 ? 'deployed' : 'superseded', chartVersion: '1', appVersion: '1', updated: '2026-12-01T00:00:00Z', description: `rev ${revision}` })
  const open = (history: (qc: QueryClient) => void) => {
    tabState.tab = 'history'
    const qc = client()
    qc.setQueryData(['helm-release', 'monitoring', 'kps'], release)
    failQuery(qc, ['helm-release', 'monitoring', 'kps'], 500, 'gone')
    history(qc)
    return page(qc)
  }
  const buttons = (html: string) => [...html.matchAll(/<button[^>]*data-testid="helm-rollback-(\d+)"[^>]*>/g)].map((m) => [Number(m[1]), m[0].includes(' disabled=""')])
  const rowOf = (html: string, description: string) => html.split('<tr').find((r) => r.includes(`>${description}<`)) ?? ''

  it('takes the newest revision of the history as the current one, and offers a rollback to the one held', () => {
    const html = open((qc) => qc.setQueryData(['helm-history', 'monitoring', 'kps'], [rev(3), rev(4)]))
    expect(rowOf(html, 'rev 4')).toContain('>current<')
    expect(rowOf(html, 'rev 3')).not.toContain('>current<')
    expect(buttons(html)).toEqual([[3, false]])
    expect(html).not.toContain('helm-rollback-off')
  })

  it('offers no rollback and says why when the history could not be read again either', () => {
    const html = open((qc) => {
      qc.setQueryData(['helm-history', 'monitoring', 'kps'], [rev(2), rev(3)])
      const q = qc.getQueryCache().find({ queryKey: ['helm-history', 'monitoring', 'kps'] })!
      q.setState({ ...q.state, status: 'error', error: new Error('down') as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    })
    expect(html).toContain('data-testid="helm-rollback-off"')
    expect(html).toContain(en.helmReleaseDetail.history.rollbackOff)
    expect(html).not.toContain('>current<')
    expect(buttons(html)).toEqual([[3, true], [2, true]])
  })

  it('offers no rollback when the history is older than the release held', () => {
    const html = open((qc) => qc.setQueryData(['helm-history', 'monitoring', 'kps'], [rev(1), rev(2)]))
    expect(buttons(html)).toEqual([[2, true], [1, true]])
    expect(html).toContain('data-testid="helm-rollback-off"')
  })
})
