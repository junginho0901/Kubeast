import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({ keys: {} as Record<string, unknown> }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../useShortcuts', () => ({ useShortcuts: (_scope: string, keys: Record<string, unknown>) => { seen.keys = keys } }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('./LayoutEditor', () => ({ default: () => null }))
vi.mock('./PanelEditor', () => ({ default: () => null }))
vi.mock('./VariablesEditor', () => ({ default: () => null }))
vi.mock('./SettingsEditor', () => ({ default: () => null }))

import { ConfirmContext } from '@/services/confirm'
import type { DashboardEnvelope } from '../model'
import DashboardEditor from './DashboardEditor'

// A dashboard kept from files has no Save in the editor, by the button or by the key.

const envelope = {
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: 'd1', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 },
    spec: { time: { from: 'now-6h', to: 'now' }, panels: {}, layout: { items: [] } },
  },
  visibility: 'shared', owner_user_id: 'provisioner:platform', created_at: '', updated_at: '',
} as unknown as DashboardEnvelope

function keys(opened: DashboardEnvelope): string[] {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { id: 'u1', name: 'me', permissions_matrix: { '*': ['*'] } })
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc },
    createElement(ConfirmContext.Provider, { value: async () => true }, createElement(DashboardEditor, { envelope: opened })))))
  return Object.keys(seen.keys)
}

describe("the editor's save key", () => {
  it('is bound for a dashboard the person changes, not for one kept from files', () => {
    expect(keys(envelope)).toContain('save')
    expect(keys({ ...envelope, provisioned: { source: 'platform', missing: false } })).not.toContain('save')
  })
})
