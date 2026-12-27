import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { ResourceDetailContext } from '@/components/ResourceDetailContext'
import ResourceDetailDrawer from '@/components/ResourceDetailDrawer'
import ConfigMapInfo from '@/components/resource-detail/ConfigMapInfo'
import AdvancedSearch from '@/pages/AdvancedSearch'
import { ConfirmContext } from '@/services/confirm'
import { DockWindowContext } from '@/components/dock/DockWindowContext'
import { consoleModule } from '@/modules/console/contract'

// A ConfigMap answered with values hidden says so wherever it is read; a hidden value, an empty one and a whole one
// read differently.

const yaml = vi.hoisted(() => ({ data: { yaml: '' } as { yaml: string; hidden_keys?: string[] } }))
const search = vi.hoisted(() => ({ read: undefined as unknown, queryFn: undefined as undefined | ((a: object) => Promise<unknown>), answer: {} as object }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/resource-detail/PolicyViolations', () => ({ default: () => null }))
vi.mock('@/components/resource-detail/useResourceYaml', () => ({
  useResourceYaml: () => ({ yamlData: yaml.data, yamlLoading: false, yamlFetching: false, yamlError: null, setYamlRefreshNonce: () => {}, isYamlDirty: false, setIsYamlDirty: () => {}, handleApplyYaml: async () => ({ kept: 0, unchanged: false }), handlePreviewYaml: async () => null, invalidateAfterApply: () => {} }),
}))
vi.mock('@tanstack/react-query', async (original) => {
  const real = await original<typeof import('@tanstack/react-query')>()
  return {
    ...real,
    useQuery: (options: Parameters<typeof real.useQuery>[0]) => {
      if (options.queryKey[0] !== 'search-resources') return real.useQuery(options)
      search.queryFn = options.queryFn as typeof search.queryFn
      return { data: search.read, isLoading: false, isFetching: false, refetch: () => {} }
    },
  }
})
vi.mock('@/services/api', async (original) => {
  const real = await original<typeof import('@/services/api')>()
  return { ...real, api: { ...real.api, searchResources: async () => { if (search.answer instanceof Error) throw search.answer; return search.answer } } }
})

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en', fallbackLng: 'en', ns: ['translation', 'detail'], defaultNS: 'translation',
    resources: { en: { translation: en, detail: {} } }, interpolation: { escapeValue: false },
  })
})

const render = (el: ReactElement, seed: [unknown[], unknown][] = []) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  for (const [key, value] of seed) qc.setQueryData(key, value)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, el))))
}
const text = (catalog: unknown, key: string): string => key.split('.').reduce((o, k) => (o as Record<string, unknown>)?.[k], catalog) as string
const NOTE = () => text(en, 'configMapInfo.hiddenNote')

describe('the detail view', () => {
  const view = (answer: object) => render(createElement(ConfigMapInfo, { name: 'am', namespace: 'shop' }), [[['configmap-describe', 'shop', 'am'], answer]])
  const data = { 'alertmanager.yml': 'url: <REDACTED:alertmanager_secret>', 'app.conf': 'mode', empty: '' }

  it('says a hidden value is partly hidden, with no count of characters, and notes it', () => {
    const html = view({ data, hidden_keys: ['alertmanager.yml'] })
    expect(html).toContain('data-testid="configmap-hidden-note"')
    expect(html).toContain('>Partly hidden<')
    expect(html).not.toContain(`${data['alertmanager.yml'].length} chars`)
    expect(html).toContain('4 chars')
    expect(html).toContain('>empty<')
  })

  it('says nothing of hiding with nothing hidden', () => {
    const html = view({ data })
    expect(html).not.toContain('configmap-hidden-note')
    expect(html).not.toContain('Partly hidden')
  })
})

describe('the YAML tab', () => {
  const tab = () => render(createElement(ConfirmContext.Provider, { value: async () => true },
    createElement(DockWindowContext.Provider, { value: { instance: 1, cluster: 'a', tab: 'yaml', setTab: () => {}, draft: () => undefined, setDraft: () => {}, actions: null } },
      createElement(ResourceDetailContext.Provider, { value: { target: { kind: 'ConfigMap', name: 'am', namespace: 'shop' }, open: () => {}, close: () => {}, goBack: () => {}, canGoBack: false } },
        createElement(ResourceDetailDrawer, { tabs: consoleModule.drawerTabs ?? [] })))))

  it('notes what was hidden', () => {
    yaml.data = { yaml: 'data: {}', hidden_keys: ['alertmanager.yml'] }
    expect(tab()).toContain(NOTE())
    yaml.data = { yaml: 'data: {}' }
    expect(tab()).not.toContain(NOTE())
  })
})

describe('Advanced Search', () => {
  const page = async (answer: object) => {
    search.answer = answer
    search.read = undefined
    const app = () => render(createElement(ConfirmContext.Provider, { value: async () => true }, createElement(AdvancedSearch)))
    app()
    search.read = await search.queryFn!({ signal: undefined })
    return app()
  }

  it('says how many ConfigMaps were searched with values hidden', async () => {
    const html = await page({ kind: 'List', items: [], hidden_configmaps: 2 })
    expect(html).toContain('data-testid="search-hidden"')
    expect(html).toMatch(/data-testid="search-hidden".*?[1-9]/s)
  })

  it('says in words that the cluster refused the credentials, not only how many types failed', async () => {
    const refused = Object.assign(new Error('x'), { response: { status: 502, data: { code: 'cluster_credentials_refused', detail: 'Cluster c refused the credentials.' } } })
    const html = await page(refused)
    expect(html).toContain('data-testid="search-refused"')
    expect(html).toContain('>Cluster c refused the credentials.<')
    expect(await page(Object.assign(new Error('x'), { response: { status: 500, data: { detail: 'timed out' } } }))).not.toContain('search-refused')
  })

  it('says nothing with none', async () => {
    expect(await page({ kind: 'List', items: [] })).not.toContain('search-hidden')
  })
})

describe('the words', () => {
  it('are in both languages, the kind in English', () => {
    for (const key of ['configMapInfo.hiddenNote', 'configMapInfo.partlyHidden', 'advancedSearch.hiddenConfigMaps']) {
      expect(text(en, key), key).toBeTruthy()
      expect(text(ko, key), key).toBeTruthy()
    }
    expect(text(ko, 'configMapInfo.hiddenNote')).toContain('ConfigMap')
    expect(text(ko, 'advancedSearch.hiddenConfigMaps')).toContain('ConfigMap')
  })
})
