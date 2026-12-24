import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '../../i18n/locales/en.json'
import ko from '../../i18n/locales/ko.json'
import type { ClusterMeta } from '@/services/api/clusters'
import { SaveFailure } from '@/components/SaveFailure'
import { announceDone, clearCreated, doneNoticeNow, doneText } from '@/services/createdNoticeStore'
import { savedGroups } from './savedGroups'
import TraceStoreFields from './TraceStoreFields'
import type { TraceStoreForm } from './traceStoreService'
import AdminClusters from './Clusters'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
const html = (el: ReactNode) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))

describe('Edit cluster: Save refused', () => {
  it('the server reason is drawn in the footer, which stays in view, not at the end of the scrolling body', () => {
    const src = readFileSync(join(__dirname, 'EditClusterDialog.tsx'), 'utf8')
    expect(src).toMatch(/footerStart=\{error \? <SaveFailure text=\{error\} \/> : block \?/)
    expect(src).not.toMatch(/\{error && \(/)
    const out = html(createElement(SaveFailure, { text: 'tenant must be a number' }))
    expect(out).toContain('role="alert"')
    expect(out).toContain('tenant must be a number')
  })
})

describe('Edit cluster: Save went through', () => {
  it('names the cluster and what was saved, in en and ko, and the page that holds it keeps it until closed', () => {
    expect(savedGroups({ display_name: 'x', log_search_url: 'a', log_search_tenant: 'b', trace_store_url: 'c', prometheus_auth: { type: 'none' } })).toEqual(['name', 'logSearch', 'traceStore', 'prometheus'])
    // a color and label saved alone is told as such, and clearing them (null) too
    expect(savedGroups({ display_mark: { color: 'red', label: 'PROD' } })).toEqual(['mark'])
    expect(savedGroups({ display_mark: null })).toEqual(['mark'])
    announceDone('/admin/clusters', 'cluster.admin.saved', 'Saved {{name}}: {{what}}', { name: 'prod-a', groups: ['logSearch', 'traceStore'] })
    const d = doneNoticeNow()!
    expect(doneText((k, o) => i18n.t(k, o) as string, d)).toBe('Saved prod-a: log search, trace store')
    // kept as key and values, so the other language words it too
    const ko2 = i18n.getFixedT('ko')
    expect(doneText((k, o) => ko2(k, o) as string, d)).toBe('prod-a 저장됨: 로그 검색, 트레이스 저장소')
    announceDone('/admin/clusters', 'adminRoles.saved', 'Saved role {{name}}', { name: 'prod-b' })
    expect(doneNoticeNow()?.key).toBe('adminRoles.saved')
    const notice = readFileSync(join(__dirname, '../../components/CreatedNotice.tsx'), 'utf8')
    expect(notice).toContain('testId="done-notice"')
    expect(notice).toContain('data-testid="yaml-created-close"')
    clearCreated()
    expect(doneNoticeNow()).toBeNull()
  })

  it('the page announces the saved name, not the old one, and the dialog hands over the new name', () => {
    const page = readFileSync(join(__dirname, 'Clusters.tsx'), 'utf8')
    expect(page).toMatch(/onSaved=\{\(name, groups\) => \{\s*announceDone\(window\.location\.pathname, 'cluster\.admin\.saved'/)
    const dlg = readFileSync(join(__dirname, 'EditClusterDialog.tsx'), 'utf8')
    expect(dlg).toContain('onSaved(patch.display_name ?? cluster.display_name, savedGroups(patch))')
    expect(dlg).toMatch(/&& !saving\n/)
  })

  it('Register: the reason is in the footer, and a registered or deleted cluster is announced', () => {
    const reg = readFileSync(join(__dirname, 'RegisterClusterDialog.tsx'), 'utf8')
    expect(reg).toMatch(/footerStart=\{error \? <SaveFailure text=\{error\} \/> : undefined\}/)
    expect(reg).not.toContain('{error && <p')
    const page = readFileSync(join(__dirname, 'Clusters.tsx'), 'utf8')
    expect(page).toContain("announceCreated(window.location.pathname, [{ kind: 'Cluster', name }])")
    expect(page).toContain("announceDeleted(window.location.pathname, { kind: 'Cluster', name: deleteTarget.display_name })")
    expect(page).not.toMatch(/truncate max-w-\[260px\]/)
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
    const out = html(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(AdminClusters))))
    expect(out).toMatch(/<span class="block truncate" title="https:\/\/a+\.example:6443">[^<]*<\/span><span class="mt-1 flex min-h-5 flex-wrap gap-1" data-testid="cluster-badges-c1">/)
    expect(out).toContain('data-testid="cluster-logsearch-own" title="https://l.example"')
    expect(out).not.toMatch(/<td class="[^"]*truncate/)
    expect(out).toContain('max-w-[320px]')
  })
  it('draw no empty line when a cluster has none, so the address sits level with the other columns', () => {
    const c: ClusterMeta = { id: 'c2', display_name: 'c2', mode: 'external', api_server_url: 'https://api.example:6443', is_self_cluster: false, health_status: 'healthy', created_by: 'x', created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, enabled: false } } })
    qc.setQueryData(['clusters-all'], [c])
    qc.setQueryData(['me'], { id: 'me', name: 'admin', permissions_matrix: { '*': ['*'] } })
    const out = html(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(AdminClusters))))
    expect(out).toContain('title="https://api.example:6443"')
    expect(out).not.toContain('cluster-badges-c2')
  })
  it('keep the line\'s height once there is a badge, so a wrapped line does not shift the row below', () => {
    const c: ClusterMeta = { id: 'c3', display_name: 'c3', mode: 'external', api_server_url: 'https://api.example:6443', is_self_cluster: false, health_status: 'healthy', created_by: 'x', created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z', log_search_service: 'logs/loki:3100' }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, enabled: false } } })
    qc.setQueryData(['clusters-all'], [c])
    qc.setQueryData(['me'], { id: 'me', name: 'admin', permissions_matrix: { '*': ['*'] } })
    const out = html(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(AdminClusters))))
    expect(out).toMatch(/class="mt-1 flex min-h-5 flex-wrap gap-1" data-testid="cluster-badges-c3"/)
  })
})
