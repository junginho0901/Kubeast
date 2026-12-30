import { afterEach, describe, expect, it, vi } from 'vitest'

// The picture of an AI draft inside the new-dashboard screen (ai/draft/draftPreviewPane): the view of the document alone,
// with its fields held in memory, so the editor's address, shortcuts and floating-chat layer stay the editor's own.

const seen = vi.hoisted(() => ({
  frames: [] as Array<Record<string, unknown>>,
  mounts: 0,
  onChange: null as null | ((name: string, values: string[]) => void),
  shortcuts: [] as Array<boolean | undefined>,
  layers: [] as unknown[],
  search: '',
  notes: 0,
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', async () => {
  const { useEffect } = await import('react')
  function Frame(props: Record<string, unknown>) {
    seen.frames.push(props)
    useEffect(() => { seen.mounts++ }, [])
    return null
  }
  return { default: Frame }
})
vi.mock('./VariablesBar', () => ({ default: (props: { onChange: (name: string, values: string[]) => void }) => { seen.onChange = props.onChange; return null } }))
vi.mock('./NotesBar', () => ({ default: () => { seen.notes++; return null } }))
vi.mock('./useShortcuts', async (original) => ({ ...(await original<typeof import('./useShortcuts')>()), useShortcuts: (_scope: string, _handlers: unknown, enabled?: boolean) => { seen.shortcuts.push(enabled) } }))
vi.mock('./api', () => ({ dashboardsApi: {}, queryApi: { labels: async () => ({ values: ['prod', 'dev'] }) }, traceApi: {} }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c', permissions_matrix: { '*': ['*'] } }) } }))
vi.mock('@/services/api/ai', () => ({ aiApi: {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('./useGrafanaAnnotations', () => import('./noGrafanaAnnotations'))
vi.mock('./useProbeStoresOff', () => ({ useProbeStoresOff: () => ({ logs: false, traces: false }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'on' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { if (input) seen.layers.push(input) } }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DraftPreviewPane from './ai/draft/draftPreviewPane'
import type { DashboardEnvelope } from './model'
import { shownZone } from './zoneTime'

const envelope = {
  visibility: 'private', owner_user_id: '', created_at: '', updated_at: '',
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: '', version: 0, name: 'ops', title: 'Ops draft', scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '5s', timezone: 'Asia/Seoul',
      variables: [{ name: 'env', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'env' } }],
      panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up{env="$env"}' }] } },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }] },
    },
  },
} as unknown as DashboardEnvelope

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.frames = []
  seen.mounts = 0
  seen.shortcuts = []
  seen.layers = []
  seen.search = ''
  seen.notes = 0
})

function Address() {
  seen.search = useLocation().search
  return null
}

async function draw(at = '/dashboards/new?tab=panels') {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: [at] },
    createElement(Address), createElement(DraftPreviewPane, { envelope }))))
  await mounted.settle()
  return mounted
}

type Ctx = { fromMs: number; toMs: number; refreshMs: number; live: boolean; scope: unknown }
const last = () => seen.frames.at(-1) as { ctx: Ctx; actions: Record<string, unknown>; openTrace: (id: string) => void; exploreBlocked?: string }

describe('the picture of an AI draft in the editor', () => {
  it('draws the panels and nothing of the dashboard page', async () => {
    const m = await draw()
    expect(seen.frames.length).toBeGreaterThan(0)
    for (const id of ['dashboard-view', 'dashboard-back', 'dashboard-edit', 'dashboard-preview-banner', 'view-ai-draft-link']) expect(m.find(id)).toBeNull()
    expect(seen.notes).toBe(0)
    expect(last().actions).toEqual({})
  })

  it('takes no shortcut, floating-chat layer or refresh from the editor', async () => {
    await draw()
    expect(seen.shortcuts.length).toBeGreaterThan(0)
    expect(seen.shortcuts.every((on) => on === false)).toBe(true)
    expect(seen.layers).toEqual([])
    expect(last().ctx.refreshMs).toBe(0)
  })

  it('reads none of the editor address, and a variable chosen in it leaves the address as it was', async () => {
    await draw('/dashboards/new?tab=panels&from=now-30d&var-env=stale')
    expect(last().ctx.toMs - last().ctx.fromMs).toBe(3_600_000)
    expect(JSON.stringify(last().ctx.scope)).not.toContain('stale')
    await act(async () => { seen.onChange?.('env', ['dev']) })
    await mounted?.settle()
    expect(JSON.stringify(last().ctx.scope)).toContain('dev')
    expect(seen.search).toBe('?tab=panels&from=now-30d&var-env=stale')
  })

  it('writes its times in the zone the draft names, and gives the screen its own back', async () => {
    const m = await draw()
    expect(shownZone()).toBe('Asia/Seoul')
    await m.unmount()
    mounted = null
    expect(shownZone()).toBe('')
  })

  it('opens an exemplar trace over the editor, and offers no way to Explore, which would lose the draft', async () => {
    await draw()
    expect(last().exploreBlocked).toBe('dashboards.ai.draft.exploreLeaves')
    await act(async () => { last().openTrace('ab12') })
    expect(seen.search).toBe('?tab=panels&trace=ab12')
  })

  it('folded and opened again keeps the same panels, so nothing is read anew', async () => {
    const m = await draw()
    const before = last().ctx
    await m.click(m.find('ai-draft-picture-toggle'))
    expect(m.props(m.find('ai-draft-picture-toggle'))['aria-expanded']).toBe(false)
    await m.click(m.find('ai-draft-picture-toggle'))
    expect(seen.mounts).toBe(1)
    expect(last().ctx.fromMs).toBe(before.fromMs)
  })
})
