import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
// the tabs' editors are not what this reads: the header and its notes
vi.mock('./LayoutEditor', () => ({ default: () => null }))
vi.mock('./PanelEditor', () => ({ default: () => null }))
vi.mock('./VariablesEditor', () => ({ default: () => null }))
vi.mock('./SettingsEditor', () => ({ default: () => null }))

import en from '@/i18n/locales/en.json'
import { ConfirmContext } from '@/services/confirm'
import { addDashboardsStrings } from '../strings'
import type { Grants } from '../access'
import type { DashboardEnvelope } from '../model'
import DashboardEditor from './DashboardEditor'

// The editor offers Save as the other screens offer their write controls (access.ts): to a person who may change the
// dashboard's cluster, by a grant not limited to namespaces, and for a new dashboard while some cluster's grant may.
// A grant limited to namespaces holds the write key and is told why there is no Save; one without the key is told so.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const READ = 'resource.dashboard.read'
const WRITE = 'resource.dashboard.write'
const writer: Grants = { permissions_matrix: { c1: [READ, WRITE] } }
const limited: Grants = { permissions_matrix: { c1: [READ, WRITE] }, cluster_namespaces: { c1: ['web'] } }
const reader: Grants = { permissions_matrix: { c1: [READ] } }
const limitedHereOnly: Grants = { permissions_matrix: { c1: [READ, WRITE], c2: [READ, WRITE] }, cluster_namespaces: { c1: ['web'] } }

const envelope: DashboardEnvelope = {
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: '00000000-0000-4000-8000-000000000051', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 },
    spec: { time: { from: 'now-6h', to: 'now' }, panels: {}, layout: { items: [] } },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
}

function editor(me: Grants, opened: DashboardEnvelope | null): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { id: 'u1', name: 'me', ...me })
  qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'Cluster one' }, { id: 'c2', display_name: 'Cluster two' }])
  return renderToStaticMarkup(
    createElement(MemoryRouter, null,
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ConfirmContext.Provider, { value: async () => true }, createElement(DashboardEditor, { envelope: opened }))))))
}
const shown = (html: string) => ['editor-save', 'editor-limited', 'editor-no-write'].filter((id) => html.includes(`data-testid="${id}"`))

describe("the editor's Save", () => {
  it('shows to a writer of the dashboard\'s cluster whose grant is not limited to namespaces', () => {
    expect(shown(editor(writer, envelope))).toEqual(['editor-save'])
  })

  it('is hidden from a grant limited to namespaces, which is told why', () => {
    const html = editor(limited, envelope)
    expect(shown(html)).toEqual(['editor-limited'])
    expect(html).toContain('Your grant here is limited to namespaces, and such a grant changes no dashboard: the editor has no Save.')
    // limited on the dashboard's cluster though not on another
    expect(shown(editor(limitedHereOnly, envelope))).toEqual(['editor-limited'])
  })

  it('is hidden from a person without the write key, who is told so', () => {
    expect(shown(editor(reader, envelope))).toEqual(['editor-no-write'])
  })

  it('shows for a new dashboard while some cluster\'s grant may change dashboards', () => {
    expect(shown(editor(writer, null))).toEqual(['editor-save'])
    expect(shown(editor(limitedHereOnly, null))).toEqual(['editor-save'])
    expect(shown(editor(limited, null))).toEqual(['editor-limited'])
  })
})

describe("the editor when /auth/me did not answer", () => {
  it('says nothing of the write key: a failed read is no grant without it', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
    qc.getQueryCache().build(qc, { queryKey: ['me'] }).setState({ status: 'error', error: { response: { status: 502 }, message: 'x' } as never, errorUpdateCount: 1, fetchStatus: 'idle' })
    qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'Cluster one' }])
    const html = renderToStaticMarkup(
      createElement(MemoryRouter, null,
        createElement(QueryClientProvider, { client: qc },
          createElement(I18nextProvider, { i18n },
            createElement(ConfirmContext.Provider, { value: async () => true }, createElement(DashboardEditor, { envelope }))))))
    expect(shown(html)).not.toContain('editor-no-write')
    expect(shown(html)).not.toContain('editor-limited')
  })
})
