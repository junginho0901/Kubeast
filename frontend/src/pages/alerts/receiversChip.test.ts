import { act, createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { mount } from '@/testing/renderTest'

// The Receivers & routes tab is on the Alerts screen only with alerting.mode b, and not for a grant limited to namespaces.

const at = vi.hoisted(() => ({ mode: undefined as 'b' | 'c' | undefined, placeholder: false, namespaces: undefined as string[] | undefined, reads: true }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: (key: string) => key !== 'resource.pod.read' || at.reads, clusterNamespaces: at.namespaces }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({
  useClusterFeatures: () => ({ data: { ai: { enabled: true }, alertInvestigation: { enabled: true }, prometheus: { enabled: false }, ...(at.mode ? { alerting: { mode: at.mode } } : {}) }, isPlaceholderData: at.placeholder }),
}))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => false }))
vi.mock('@/services/api', async (original) => ({ ...(await original<object>()), api: { listAlertInbox: async () => ({ items: [], total: 0, counts: { firing: 0, stale: 0, resolved: 0 }, stale_hours: 24, severities: [] }) } }))
vi.mock('./ReceiversTab', () => ({ default: () => createElement('div', { 'data-testid': 'receivers-stub' }) }))

import AlertInbox from './AlertInbox'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const chip = () => renderToStaticMarkup(createElement(MemoryRouter, null,
  createElement(QueryClientProvider, { client: new QueryClient() }, createElement(I18nextProvider, { i18n }, createElement(AlertInbox))))).includes('data-testid="alert-tab-receivers"')

describe('the Receivers & routes tab button', () => {
  it('is there in mode b alone, for a grant over the whole cluster', () => {
    expect(chip()).toBe(false)
    at.mode = 'c'
    expect(chip()).toBe(false)
    at.mode = 'b'
    expect(chip()).toBe(true)
    at.placeholder = true
    expect(chip()).toBe(false)
    at.placeholder = false
    at.namespaces = ['mon']
    expect(chip()).toBe(false)
    at.namespaces = undefined
    at.reads = false
    expect(chip()).toBe(false)
    at.reads = true
  })

  it('opens its panel, says which routes are which, and is left by another tab', async () => {
    at.mode = 'b'
    at.namespaces = undefined
    const m = await mount(createElement(MemoryRouter, null,
      createElement(QueryClientProvider, { client: new QueryClient() }, createElement(I18nextProvider, { i18n }, createElement(AlertInbox)))))
    await m.click(m.find('alert-tab-receivers'))
    await act(async () => { await vi.dynamicImportSettled() })
    await m.settle()
    expect(m.find('receivers-stub')).not.toBeNull()
    // the dashboards module is not on here, so the rule screen is said to need it
    expect(m.find('receivers-no-rules')).not.toBeNull()
    await m.click(m.find('alert-tab-incidents'))
    await m.settle()
    expect(m.find('receivers-stub')).toBeNull()
    expect(m.find('receivers-no-rules')).toBeNull()
    await m.unmount()
  })
})
