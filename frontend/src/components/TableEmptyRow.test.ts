import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '../i18n/locales/en.json'
import { TableEmptyRow } from './TableEmptyRow'
import { recordListStatus, resetListStatus } from '../services/listStatusStore'
import { forgetRefusedAt, recordForbidden, resetForbidden } from '../services/forbiddenStore'

// what the notice tells the floating chat: sharedNotices.chat.test.ts
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
const render = (props: Parameters<typeof TableEmptyRow>[0]) => renderToStaticMarkup(
  createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(I18nextProvider, { i18n }, createElement('table', null, createElement('tbody', null, createElement(TableEmptyRow, props))))),
)

describe("a list table's empty row", () => {
  it("says the list could not be read, with the server's reason and a retry, instead of an empty list", () => {
    const html = render({ colSpan: 4, resource: 'admin-roles', error: { response: { status: 500, data: { detail: 'database is not reachable' } }, message: 'x' } })
    expect(html).toContain('Could not read the list: database is not reachable')
    expect(html).toContain('data-testid="table-load-error"')
    expect(html).toContain('data-testid="table-load-error-retry"')
    expect(html).not.toContain('No items.')
  })

  it('says no permission, not a failed read, for a list of its own that answered 403', () => {
    const html = render({ colSpan: 4, resource: 'investigations', error: { response: { status: 403, data: { detail: 'not for you' } }, message: 'x' } })
    expect(html).toContain('You do not have permission to view')
    expect(html).toContain('data-testid="table-forbidden"')
    expect(html).not.toContain('table-load-error')
    expect(html).not.toContain('Could not read the list')
  })

  it("a list the API client saw fail on the server says the server's reason beside its code", () => {
    resetListStatus()
    recordListStatus({ url: '/cluster/deployments/all', state: 'error', code: 500, reason: 'list deployments: etcd timed out' })
    expect(render({ colSpan: 4, resource: 'deployments' })).toContain('Could not load Deployment (server error 500): list deployments: etcd timed out')
    recordListStatus({ url: '/cluster/deployments/all', state: 'error', code: 502 })
    expect(render({ colSpan: 4, resource: 'deployments' })).toContain('Could not load Deployment (server error 502).')
    resetListStatus()
  })

  it('is the shared empty text when the read worked', () => {
    expect(render({ colSpan: 4, resource: 'admin-roles' })).toContain('No items.')
    expect(render({ colSpan: 4, resource: 'admin-roles', searching: true })).toContain('No results found.')
  })

  it('says no permission while the list is refused, and "No items." once the same read answers with nothing', () => {
    resetForbidden()
    recordForbidden('/cluster/namespaces/a/configmaps?limit=50')
    expect(render({ colSpan: 4, resource: 'configmaps' })).toContain('You do not have permission to view ConfigMap')
    forgetRefusedAt('/cluster/namespaces/a/configmaps')
    const html = render({ colSpan: 4, resource: 'configmaps' })
    expect(html).toContain('No items.')
    expect(html).not.toContain('permission')
    resetForbidden()
  })
})
