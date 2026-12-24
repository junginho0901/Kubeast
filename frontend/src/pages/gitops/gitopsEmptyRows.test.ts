import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { recordForbidden, resetForbidden } from '@/services/forbiddenStore'
import { recordListStatus, resetListStatus } from '@/services/listStatusStore'
import GitopsPage from './GitopsPage'

const read = vi.hoisted(() => ({ error: null as unknown }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: undefined, error: read.error, isError: true, isLoading: false, errorUpdatedAt: 1 }),
  useQueryClient: () => ({ refetchQueries: () => {}, getQueryData: () => undefined, getQueryCache: () => ({ subscribe: () => () => {}, findAll: () => [] }) }),
}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }) }))

// The GitOps reads go to /gitops/{tool}, so the shared stores hold them under "gitops": the row keeps the screen's own
// words (the server's reason with them) and testid instead of the shared ones.
describe('the GitOps list rows when the list was not read', () => {
  const i18n = i18next.createInstance()
  beforeAll(async () => {
    await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  })
  afterEach(() => { resetForbidden(); resetListStatus() })
  const page = () => renderToStaticMarkup(createElement(I18nextProvider, { i18n },
    createElement(MemoryRouter, { initialEntries: ['/gitops/argocd'] }, createElement(GitopsPage))))

  it('gives the reason of a refused list', () => {
    read.error = { response: { status: 403, data: { detail: 'applications.argoproj.io is forbidden: User cannot list' } } }
    recordForbidden('/gitops/argocd')
    const html = page()
    expect(html).toContain('data-testid="gitops-refused"')
    expect(html).toContain('applications.argoproj.io is forbidden: User cannot list')
    expect(html).not.toContain('table-forbidden')
  })

  it('gives the reason of a failed read', () => {
    read.error = { response: { status: 500, data: { detail: 'the API server did not answer' } } }
    recordListStatus({ url: '/gitops/argocd', state: 'error', code: 500, reason: 'boom' })
    const html = page()
    expect(html).toContain('data-testid="gitops-failed-read"')
    expect(html).toContain('the API server did not answer')
    expect(html).not.toContain('table-load-error')
  })
})
