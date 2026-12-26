import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { HelmReleaseBadge } from '@/components/resource-detail/HelmReleaseBadge'
import ReleaseTable from './releases/ReleaseTable'

// A link opened in a new tab, or copied, starts on the cluster last picked in any tab: its address names this one.
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'a' }) }))
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))

const ref = { current: null }
const drawn = (element: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MemoryRouter, null, element))
const HREF = 'href="/helm/releases/shop/web?cluster=a"'

describe('the links to a release', () => {
  it('name the cluster in the list', () => {
    const release = { namespace: 'shop', name: 'web', revision: 1, status: 'deployed', chartName: 'web', chartVersion: '1.0.0', appVersion: '1', updated: '2026-12-22T00:00:00Z' }
    expect(drawn(createElement(ReleaseTable, {
      paged: [release] as never, sortedCount: 1, sortKey: null, sortDir: 'asc', onSort: () => {}, currentPage: 1, totalPages: 1, rowsPerPage: 10, onPageChange: () => {},
      tableContainerRef: ref, tableBodyRef: ref, theadRef: ref, firstRowRef: ref,
    }))).toContain(HREF)
  })

  it('name it in a drawer\'s badge', () => {
    expect(drawn(createElement(HelmReleaseBadge, { rawJson: { metadata: { annotations: { 'meta.helm.sh/release-name': 'web', 'meta.helm.sh/release-namespace': 'shop' } } } }))).toContain(HREF)
  })
})
