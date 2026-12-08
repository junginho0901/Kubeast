import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '../../i18n/locales/en.json'
import ko from '../../i18n/locales/ko.json'
import type { ClusterMeta } from '@/services/api/clusters'
import { SaveFailure, SavedNotice } from './clusterSaved'
import { savedGroups } from './savedGroups'
import TraceStoreFields from './TraceStoreFields'
import type { TraceStoreForm } from './traceStoreService'
import AdminClusters from './Clusters'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
const html = (el: ReactNode) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))

describe('Edit cluster: Save refused', () => {
  it('the server reason is drawn in the footer, which stays in view, not at the end of the scrolling body', () => {
    const src = readFileSync(join(__dirname, 'EditClusterDialog.tsx'), 'utf8')
    expect(src).toMatch(/footerStart=\{error \? <SaveFailure text=\{error\} \/> : undefined\}/)
    expect(src).not.toMatch(/\{error && \(/)
    const out = html(createElement(SaveFailure, { text: 'tenant must be a number' }))
    expect(out).toContain('role="alert"')
    expect(out).toContain('tenant must be a number')
  })
})

describe('Edit cluster: Save went through', () => {
  it('names the cluster and what was saved, in en and ko, until it is closed', () => {
    expect(savedGroups({ display_name: 'x', log_search_url: 'a', log_search_tenant: 'b', trace_store_url: 'c', prometheus_auth: { type: 'none' } })).toEqual(['name', 'logSearch', 'traceStore', 'prometheus'])
    const out = html(createElement(SavedNotice, { name: 'prod-a', groups: ['logSearch', 'traceStore'], onClose: () => {} }))
    expect(out).toContain('role="status"')
    expect(out).toContain('Saved prod-a: log search, trace store')
    expect(out).toContain('data-testid="cluster-saved-close"')
    const ko2 = i18n.getFixedT('ko')
    expect(ko2('cluster.admin.saved', { name: 'prod-a', what: ko2('cluster.admin.savedGroup.logSearch') })).toBe('prod-a 저장됨: 로그 검색')
  })

  it('the page keeps it in state, set by the save and cleared only by its close, and Save is off while it runs', () => {
    const page = readFileSync(join(__dirname, 'Clusters.tsx'), 'utf8')
    expect(page).toMatch(/onSaved=\{\(groups\) => \{\s*setSaved\(\{ name: editTarget\.display_name, groups \}\)/)
    expect(page).toMatch(/onClose=\{\(\) => setSaved\(null\)\}/)
    expect(readFileSync(join(__dirname, 'EditClusterDialog.tsx'), 'utf8')).toMatch(/&& !saving\n/)
  })
})

describe('Edit cluster: Trace store value left empty', () => {
  const form = (problem: string | null) => ({
    kind: 'tempo', url: 'https://t.example:3200', service: '', tenant: '', value: '', authType: 'none', token: '', username: '', password: '',
    stored: { auth: false }, problem, patch: {}, dirty: true, valid: false,
    setKind() {}, setUrl() {}, setService() {}, setTenant() {}, setValue() {}, setAuthType() {}, setToken() {}, setUsername() {}, setPassword() {},
  }) as unknown as TraceStoreForm
  it('says what to enter when the problem is the value', () => {
    expect(html(createElement(TraceStoreFields, { form: form('value') }))).toContain('Enter the cluster attribute value')
    expect(html(createElement(TraceStoreFields, { form: form(null) }))).not.toContain('Enter the cluster attribute value')
  })
})

describe('Clusters list: badges', () => {
  it('sit outside the API server cell\'s truncating span, so they are not cut off', () => {
    const c: ClusterMeta = { id: 'c1', display_name: 'c1', mode: 'external', api_server_url: `https://${'a'.repeat(80)}.example:6443`, is_self_cluster: false, health_status: 'healthy', created_by: 'x', created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z', prometheus_url: 'https://p.example', log_search_url: 'https://l.example' }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, enabled: false } } })
    qc.setQueryData(['clusters-all'], [c])
    qc.setQueryData(['me'], { id: 'me', name: 'admin', permissions_matrix: { '*': ['*'] } })
    const out = html(createElement(QueryClientProvider, { client: qc }, createElement(AdminClusters)))
    expect(out).toMatch(/<span class="block truncate" title="https:\/\/a+\.example:6443">[^<]*<\/span><span class="mt-1 flex flex-wrap gap-1" data-testid="cluster-badges-c1">/)
    expect(out).toContain('title="https://l.example" data-testid="cluster-logsearch-own"')
    expect(out).not.toMatch(/<td class="[^"]*truncate/)
  })
})
