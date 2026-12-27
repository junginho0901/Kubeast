import { createElement } from 'react'
import { ConfirmContext } from '@/services/confirm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const reads = vi.hoisted(() => ({ prometheus: vi.fn(), logsearch: vi.fn() }))
vi.mock('@/services/api', async (original) => {
  const real = await original<typeof import('@/services/api')>()
  return { ...real, api: { ...real.api, getPrometheusStatus: reads.prometheus, getLogSearchStatus: reads.logsearch } }
})
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
// the window's own frame (focus, portal) is not what this test holds: the fake page has no focus search
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: (p: { children?: unknown }) => p.children }))

import { mount, type Mounted } from '@/testing/renderTest'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import EditClusterDialog from '@/pages/admin/EditClusterDialog'
import type { ClusterMeta } from '@/services/api/clusters'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'

// "Check connection" reads the saved settings: with a value of that store typed and not saved it sends nothing and says
// to save first, and an answer goes away once a field of its store changes.

const UNSAVED = 'These fields have values that are not saved. Save first, then check.'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})

let m: Mounted
beforeEach(async () => {
  for (const read of Object.values(reads)) read.mockReset().mockResolvedValue({ available: true, source: 'url' })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['cluster-features', 'c1'], { prometheus: { enabled: true }, logSearch: { enabled: true, clusters: [] } })
  const cluster = { id: 'c1', display_name: 'one', mode: 'external', is_self_cluster: false, prometheus_url: 'https://prom.example.com', log_search_url: 'https://logs.example.com' } as unknown as ClusterMeta
  m = await mount(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(ConfirmContext.Provider, { value: async () => false }, createElement(EditClusterDialog, { cluster, onClose: () => {}, onSaved: () => {} })))))
  await m.settle()
})
afterEach(async () => { await m.unmount() })

const type = async (id: string, value: string) => { await m.change(m.find(id), value); await m.settle() }
const check = async (store: string) => { await m.click(m.find(`edit-${store}-check`)); await m.settle() }
const answer = (store: string) => m.find(`edit-${store}-status`)

const STORES = [
  { store: 'prometheus', saved: 'https://prom.example.com', fields: ['edit-prometheus-url', 'edit-prometheus-label', 'edit-prometheus-tenant'] },
  { store: 'logsearch', saved: 'https://logs.example.com', fields: ['edit-logsearch-url', 'edit-logsearch-label', 'edit-logsearch-tenant'] },
] as const

describe.each(STORES)('Check connection of the $store store', ({ store, saved, fields }) => {
  const read = () => reads[store as 'prometheus' | 'logsearch']

  it('sends nothing while a value is not saved, says so, and checks again once it is back', async () => {
    await type(fields[0], 'https://other.example.com')
    await check(store)
    expect(read()).not.toHaveBeenCalled()
    expect(answer(store)?.textContent).toBe(UNSAVED)
    expect(answer(store)?.attributes.role).toBe('status')
    await type(fields[0], saved)
    expect(answer(store)).toBeNull()
    await check(store)
    expect(read()).toHaveBeenCalledTimes(1)
    expect(answer(store)).not.toBeNull()
  })

  it.each(fields)('sends nothing while %s alone is not saved', async (field) => {
    await type(field, `${String(m.props(m.find(field)).value)}x`)
    await check(store)
    expect(read()).not.toHaveBeenCalled()
    expect(answer(store)?.textContent).toBe(UNSAVED)
  })

  it.each(fields)('drops the answer shown when %s changes, and does not bring it back', async (field) => {
    await check(store)
    expect(answer(store)).not.toBeNull()
    const was = String(m.props(m.find(field)).value)
    await type(field, `${was}x`)
    expect(answer(store)).toBeNull()
    await type(field, was)
    expect(answer(store)).toBeNull()
  })

  it('counts chosen credentials as not saved', async () => {
    await m.click(m.find(`edit-${store}-auth`))
    await m.click(m.findAll((o) => o.attributes.role === 'option' && o.textContent === 'Bearer token')[0] ?? null)
    await m.settle()
    await check(store)
    expect(read()).not.toHaveBeenCalled()
    expect(answer(store)?.textContent).toBe(UNSAVED)
  })

  it('does not show an answer that comes back after a field changed', async () => {
    let done: (v: unknown) => void = () => {}
    read().mockImplementationOnce(() => new Promise((r) => { done = r }))
    await check(store)
    await type(fields[0], 'https://other.example.com')
    done({ available: true, source: 'url' })
    await m.settle()
    expect(answer(store)).toBeNull()
  })
})
