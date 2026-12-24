import { afterEach, describe, expect, it, vi } from 'vitest'

// The panel editor opened from the dashboard editor is given the dashboard's week start, fiscal year and now delay, so
// its preview reads the range as the view does. The editor runs in react-dom with a few DOM parts (renderTest.ts); the
// tabs under it are replaced by parts that record what they were given.

const seen = vi.hoisted(() => ({
  onEdit: null as null | ((key: string) => void),
  editorContext: null as null | Record<string, unknown>,
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('../strings', () => ({}))
vi.mock('./LayoutEditor', () => ({ default: (props: { onEdit: (key: string) => void }) => { seen.onEdit = props.onEdit; return null } }))
vi.mock('./PanelEditor', () => ({ default: (props: { context: Record<string, unknown> }) => { seen.editorContext = props.context; return null } }))
vi.mock('./VariablesEditor', () => ({ default: () => null }))
vi.mock('./SettingsEditor', () => ({ default: () => null }))
vi.mock('./JsonEditor', () => ({ default: () => null }))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { ConfirmContext } from '@/services/confirm'
import { mount, type Mounted } from '../renderTest'
import type { DashboardEnvelope } from '../model'
import DashboardEditor from './DashboardEditor'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.onEdit = null
  seen.editorContext = null
})

const envelope = (spec: Record<string, unknown>): DashboardEnvelope => ({
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: '00000000-0000-4000-8000-000000000051', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 },
    spec: { time: { from: 'now-6h', to: 'now' }, panels: { p1: { kind: 'text' } }, layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 4 }] }, ...spec },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
} as DashboardEnvelope)

describe('the dashboard editor\'s panel editor', () => {
  it('is given the week start, the fiscal year and the now delay of the document', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['me'], { id: 'u1', name: 'me', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } })
    qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'Cluster one' }])
    mounted = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc },
      createElement(ConfirmContext.Provider, { value: async () => true }, createElement(DashboardEditor, { envelope: envelope({ weekStart: 'monday', fiscalYearStartMonth: 3, nowDelay: '1m' }) })))))
    await mounted.settle()
    expect(seen.onEdit).not.toBeNull()
    const { act } = await import('react')
    await act(async () => { seen.onEdit!('p1') })
    await mounted.settle()
    expect(seen.editorContext?.timeSpec).toEqual({ weekStart: 'monday', fiscalYearStartMonth: 3, nowDelay: '1m' })
  })
})
