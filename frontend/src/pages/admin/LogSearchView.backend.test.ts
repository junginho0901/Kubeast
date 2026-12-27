import { createElement, type ReactElement, type ReactNode } from 'react'
import { ConfirmContext } from '@/services/confirm'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { LogSearchView } from '@/components/LogSearchView'
import EditClusterDialog from '@/pages/admin/EditClusterDialog'

// The log search's words follow features.logSearch.backend: LogsQL and VictoriaLogs wording only when it says
// victorialogs; with Loki (no backend field) the texts are those of before. The registration window reads the features
// the app holds in its cache and sends no request of its own.

let features: Record<string, unknown> = {}
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: features }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: ({ children }: { children?: ReactNode }) => children }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const draw = (element: ReactElement, client = new QueryClient()) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, element))))

const view = () => draw(createElement(LogSearchView, { namespace: 'ns' }))
const dialog = (backend?: 'victorialogs') => {
  const client = new QueryClient()
  client.setQueryData(['cluster-features', 'c1'], { logSearch: { enabled: true, clusters: [], ...(backend ? { defaultBackend: backend } : {}) } })
  return draw(createElement(ConfirmContext.Provider, { value: async () => false }, createElement(EditClusterDialog, { cluster: { id: 'c1', display_name: 'c1', mode: 'external' } as never, onClose: () => {}, onSaved: () => {} })), client)
}

describe('LogSearchView', () => {
  it('names the query button LogQL with Loki', () => {
    features = { logSearch: { enabled: true, clusters: [], logql: true } }
    const html = view()
    expect(html).toContain('data-testid="logsearch-logql"')
    expect(html).toContain('>LogQL<')
    expect(html).toContain('The cluster and namespace matchers are added to every selector.')
    expect(html).not.toContain('LogsQL')
  })

  it('names it LogsQL with VictoriaLogs', () => {
    features = { logSearch: { enabled: true, clusters: [], logql: true, backend: 'victorialogs' } }
    const html = view()
    expect(html).toContain('>LogsQL<')
    expect(html).toContain('Write the query yourself in LogsQL (VictoriaLogs).')
    expect(html).not.toContain('>LogQL<')
  })
})

describe('EditClusterDialog log store fields', () => {
  it('keeps the Loki words without a backend', () => {
    const html = dialog()
    expect(html).toContain('https://loki.example.com')
    expect(html).toContain('loki/loki:3100')
    expect(html).toContain('For a multi-tenant Loki.')
    expect(html).not.toContain('AccountID')
    expect(html).not.toContain('https://victorialogs.example.com')
    expect(html).not.toContain('victorialogs/victorialogs:9428')
  })

  it('uses the VictoriaLogs words with it', () => {
    const html = dialog('victorialogs')
    expect(html).toContain('https://victorialogs.example.com')
    expect(html).toContain('victorialogs/victorialogs:9428')
    expect(html).toContain('Tenant (AccountID[:ProjectID])')
    expect(html).toContain('AccountID:ProjectID (numbers). Empty = 0:0.')
    expect(html).not.toContain('https://loki.example.com')
    expect(html).not.toContain('For a multi-tenant Loki.')
    expect(html).not.toContain('loki/loki:3100')
  })
})

describe('the new keys', () => {
  const keysOf = (o: Record<string, unknown>, prefix = ''): string[] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keysOf(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`]))
  it('are in en and ko alike', () => {
    for (const k of ['clusterView.logSearch.logsql', 'clusterView.logSearch.logsqlTitle', 'clusterView.logSearch.logsqlLabel', 'clusterView.logSearch.logsqlPlaceholder', 'clusterView.logSearch.summaryNoBytes', 'cluster.edit.logSearch.tenantVl']) {
      expect(keysOf(en as never)).toContain(k)
      expect(keysOf(ko as never)).toContain(k)
    }
  })
})
