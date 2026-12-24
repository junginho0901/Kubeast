import { afterEach, describe, expect, it, vi } from 'vitest'

// A panel reads only while it is near the screen and the tab is shown: what a Drilldown breakdown (a PanelFrame) hands
// the read as its switch, counted with the page's two answers set each way. The read itself is replaced.

const state = vi.hoisted(() => ({ near: false, visible: true, enabled: [] as boolean[] }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, state.near],
  usePageVisible: () => state.visible,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./usePanelResult', () => ({
  usePanelResult: (_r: unknown, enabled: boolean) => { state.enabled.push(enabled); return { result: null, loading: false, refreshing: false } },
}))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import PanelFrame from './PanelFrame'
import type { Panel } from './model'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  state.enabled = []
})

const panel = { kind: 'timeseries', title: 'by pod', queries: [{ refId: 'A', expr: 'up' }] } as unknown as Panel
const draw = async () => {
  mounted = await mount(createElement(MemoryRouter, null, createElement(PanelFrame, {
    name: 'drilldown-by:pod', panel, title: 'by pod', ctx: { cluster: 'c1', fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
  } as never)))
  await mounted.settle()
}

describe('a panel of the Drilldown grid', () => {
  it('is switched off while it is away from the screen or the tab is hidden, and on only when near and shown', async () => {
    state.near = false
    await draw()
    expect(state.enabled.length).toBeGreaterThan(0)
    expect(state.enabled.every((e) => e === false)).toBe(true)
    await mounted?.unmount()
    state.enabled = []
    state.near = true
    state.visible = false
    await draw()
    expect(state.enabled.every((e) => e === false)).toBe(true)
    await mounted?.unmount()
    state.enabled = []
    state.visible = true
    await draw()
    expect(state.enabled.at(-1)).toBe(true)
  })
})
