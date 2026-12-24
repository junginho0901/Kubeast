import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import type { HygieneReview } from '@/services/api/hygiene'
import { api } from '@/services/api'
import { serverPageRead } from '@/utils/fitServerPage'
import ClusterHygiene from './ClusterHygiene'

// Under Fit the sign-off history's first page is one block of 50 read once. The answer keeps the block's own size, so
// the pager counts pages by the rows that fit now, not by the size the block was read at: a window that grows after the
// read (7 rows, then 8) still pages by 8 and "Next" moves on.

const pick = { cluster: '', tab: '' }
vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return {
    ...real,
    useState: (initial: unknown) => {
      if (initial === '' && pick.cluster) {
        const cluster = pick.cluster
        pick.cluster = ''
        return real.useState(cluster)
      }
      if (initial === 'findings' && pick.tab) {
        const tab = pick.tab
        pick.tab = ''
        return real.useState(tab)
      }
      return real.useState(initial)
    },
  }
})
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const review = (i: number): HygieneReview => ({
  id: `r${i}`, cluster: 'c1', reviewed_by_email: 'a@b.c', reviewed_at: '2026-11-15T00:00:00Z', note: `n${i}`,
  counts: { critical: 0, warning: 0, info: 0, exempt: 0 },
})

afterEach(() => vi.restoreAllMocks())

describe('Cluster hygiene sign-off history under Fit', () => {
  it('pages by the rows that fit now, not by the size the first block was read at', () => {
    pick.cluster = 'c1'
    pick.tab = 'history'
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    qc.setQueryData(['clusters', 'all', true], [{ id: 'c1', display_name: 'c1' }])
    // the answer the page's read makes: the first block of 50 (limit is the block's size), 20 rows came back of 100
    qc.setQueryData(['hygiene', 'c1', 'history', 1, serverPageRead(1, 7, true)], { items: Array.from({ length: 20 }, (_, i) => review(i)), total: 100, page: 1, limit: 50 })
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(ClusterHygiene)))))
    const perPage = Number(/data-testid="hygiene-history-pager" data-rows-per-page="(\d+)"/.exec(html)?.[1])
    const rows = html.match(/data-testid="hygiene-history-row"/g)?.length ?? 0
    expect(perPage).toBeGreaterThan(0)
    expect(perPage, 'the pager is not the block\'s 50').toBeLessThan(50)
    expect(rows, 'the rows shown are the rows that fit').toBe(Math.min(perPage, 20))
  })

  it('reads the first block with the 50 the pager is made from', async () => {
    pick.cluster = 'c1'
    pick.tab = 'history'
    const read = vi.spyOn(api, 'listHygieneReviews').mockResolvedValue({ items: Array.from({ length: 50 }, (_, i) => review(i)), total: 100 })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    qc.setQueryData(['clusters', 'all', true], [{ id: 'c1', display_name: 'c1' }])
    renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(ClusterHygiene)))))
    // a server render makes the query and its read; run the read as the browser does
    const query = qc.getQueryCache().findAll({ queryKey: ['hygiene', 'c1', 'history'] })[0]
    await query.fetch()
    expect((query.state.data as { limit: number }).limit, 'the answer says the block was read at 50').toBe(50)
    expect(read).toHaveBeenCalledWith('c1', expect.objectContaining({ limit: 50, offset: 0 }))
  })
})
