import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { expect, it, vi } from 'vitest'

import { mount } from '@/testing/renderTest'

type Draft = { doc: { spec: { time: { from: string; to: string } } } }
const seen = vi.hoisted(() => ({ change: (_: Record<string, string>) => {}, drafts: [] as unknown[] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('./LayoutEditor', () => ({ default: () => null }))
vi.mock('./PanelEditor', () => ({ default: () => null }))
vi.mock('./VariablesEditor', () => ({ default: () => null }))
vi.mock('./SettingsEditor', () => ({ default: (p: { onChange: typeof seen.change }) => { seen.change = p.onChange; return null } }))
vi.mock('./docHistory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./docHistory')>()),
  loadDraft: () => null,
  saveDraft: (_storage: unknown, _id: string, draft: unknown) => { seen.drafts.push(draft); return true },
}))

import en from '@/i18n/locales/en.json'
import { ConfirmContext } from '@/services/confirm'
import { addDashboardsStrings } from '../strings'
import type { DashboardEnvelope } from '../model'
import DashboardEditor from './DashboardEditor'

it("keeps a range still being typed in the tab's draft as its moment in the dashboard's zone", async () => {
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
  const envelope: DashboardEnvelope = {
    dashboard: {
      apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
      metadata: { id: '00000000-0000-4000-8000-000000000051', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 },
      spec: { time: { from: 'now-6h', to: 'now' }, timezone: 'utc', panels: {}, layout: { items: [] } },
    },
    visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  qc.setQueryData(['me'], { id: 'u1', name: 'me', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } })
  qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'Cluster one' }])
  const m = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n },
    createElement(ConfirmContext.Provider, { value: async () => true }, createElement(DashboardEditor, { envelope }))))))
  await m.settle()
  const [tab] = m.findAll((n) => m.props(n)?.role === 'tab' && String(n.textContent ?? '').includes('Settings'))
  if (tab) await act(async () => { (m.props(tab).onClick as (e: unknown) => void)({ preventDefault() {}, stopPropagation() {} }) })
  await act(async () => { seen.change({ timeFrom: '2026-12-01 10:00' }) })
  await m.settle()
  expect((seen.drafts.at(-1) as Draft).doc.spec.time.from).toBe('2026-12-01T10:00:00Z')
  await m.unmount()
})
