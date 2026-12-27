import { afterEach, describe, expect, it, vi } from 'vitest'

// What a panel's frame passes on, seen in what is drawn: the variables it hands the drawing body (the key the size gate
// and a series view keep a choice by), the cluster, and the header's Cancel, which shows for a slow read that has a way to
// cancel and calls it. The frame runs in react-dom with a few DOM parts (renderTest.ts); the read and the page it sits in
// are replaced.

const state = vi.hoisted(() => ({
  read: null as unknown,
  slow: true,
  body: { last: null as null | Record<string, unknown> },
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: (on: boolean) => on && state.slow,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./WhyEmpty', () => ({
  default: (props: { cluster: string; exprs: string[] }) => createElement('div', { 'data-testid': 'why-empty', 'data-cluster': props.cluster, 'data-exprs': props.exprs.join('|') }),
}))
vi.mock('./usePanelResult', () => ({ usePanelResult: () => state.read }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./panels/bodies', () => ({
  PANEL_BODIES: new Proxy({}, { get: () => (props: Record<string, unknown>) => { state.body.last = props; return null } }),
}))

import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import { variablesKey } from './bigPicture'
import PanelFrame from './PanelFrame'
import { AlarmOnlyContext } from './alarmContext'
import type { Panel } from './model'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  state.body.last = null
})

const panel = { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }] } as unknown as Panel
const variable = { name: 'ns', kind: 'custom', value: ['prod', 'dev'], text: ['prod', 'dev'], options: [] }
const result = { frames: [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [1, 2] }], moreSeries: 0, logs: [], logsTruncated: false }
const read = (extra: Record<string, unknown> = {}) => ({ result, loading: false, refreshing: false, unavailable: false, ...extra })
const frame = async (extra: Record<string, unknown> = {}) => {
  mounted = await mount(createElement(MemoryRouter, null, createElement(PanelFrame, {
    name: 'p1', panel, title: 'CPU',
    ctx: { cluster: 'kind-a', fromMs: 0, toMs: 3_600_000, scope: { variables: [variable], fromMs: 0, toMs: 3_600_000 } },
    ...extra,
  } as never)))
  return mounted
}

describe('the panel frame', () => {
  it('S5: gives the drawing the dashboard\'s variables as the key a view keeps its choice by', async () => {
    state.read = read()
    await frame()
    const key = variablesKey([variable])
    expect(key).not.toBe(variablesKey([]))
    expect(state.body.last?.variablesKey).toBe(key)
    expect(state.body.last?.cluster).toBe('kind-a')
  })

  it('S1: the menu\'s Explore is a link, and with the view\'s reason it is off with the reason under it', async () => {
    state.read = read()
    const open = async (extra?: Record<string, unknown>) => {
      const m = await frame(extra)
      await m.click(m.find('panel-menu'))
      return m
    }
    const linked = await open()
    expect(linked.find('panel-menu-explore')).not.toBeNull()
    await linked.unmount()
    const blocked = await open({ exploreBlocked: 'Explore reads kind-b' })
    expect(blocked.find('panel-menu-explore')).toBeNull()
    expect(blocked.find('panel-menu-explore-blocked')?.textContent).toContain('Explore reads kind-b')
  })

  it('S8: an empty answer to a Prometheus query has the "why empty" button under No data, with the cluster and the query', async () => {
    state.read = read({ result: { ...result, frames: [] } })
    const m = await frame()
    expect(m.find('panel-no-data')).not.toBeNull()
    const why = m.find('why-empty')
    expect(why?.attributes['data-cluster']).toBe('kind-a')
    expect(why?.attributes['data-exprs']).toBe('up')
  })

  it('S8: a panel that drew its series has no "why empty"', async () => {
    state.read = read()
    expect((await frame()).find('why-empty')).toBeNull()
  })

  it('PS-G7: the store\'s warnings are a yellow mark on the header with their text, and none without them', async () => {
    state.read = read({ result: { ...result, warnings: ['one', 'two'] } })
    const mark = (await frame()).find('panel-warnings-icon')
    expect(mark?.attributes?.['data-count']).toBe('2')
    expect(mark?.attributes?.title).toBe('dashboards.panel.storeWarnings')
    await mounted?.unmount()
    state.read = read()
    expect((await frame()).find('panel-warnings-icon')).toBeNull()
  })

  it("where a query is written the store's infos are their own mark, not the warnings' yellow one, and none without them", async () => {
    state.read = read({ result: { ...result, infos: ['one'] } })
    const m = await frame({ marksInfos: true })
    const mark = m.find('panel-infos-icon')
    expect(mark?.attributes?.['data-count']).toBe('1')
    expect(mark?.attributes?.title).toBe('dashboards.panel.storeInfos')
    expect(mark?.attributes?.class).not.toContain('warning')
    expect(m.find('panel-warnings-icon')).toBeNull()
    await m.unmount()
    state.read = read()
    expect((await frame({ marksInfos: true })).find('panel-infos-icon')).toBeNull()
  })

  it('keeps the corner of a panel with no title showing while it has the infos mark', async () => {
    state.read = read({ result: { ...result, infos: ['one'] } })
    const m = await frame({ marksInfos: true, title: '', panel: { ...panel, title: '' } })
    const header = m.find('panel-infos-icon')?.parentNode as unknown as { attributes: Record<string, string> }
    expect(header.attributes['data-headless']).toBe('true')
    expect(header.attributes.class).not.toContain('opacity-0')
  })

  it("a dashboard's panel has no mark of the store's infos: they are read under Show the queries", async () => {
    state.read = read({ result: { ...result, infos: ['one'] } })
    const m = await frame()
    expect([m.find('panel-infos-icon'), m.find('panel-infos')]).toEqual([null, null])
    await m.click(m.find('panel-menu'))
    await m.click(m.find('panel-menu-queries'))
    expect(m.find('panel-infos')?.textContent).toBe('dashboards.panel.storeInfos')
    expect(m.find('panel-infos-icon')).toBeNull()
  })

  it('GR-K10: transformed data with no time field says so under a time series and offers the table, not under a kind with no table', async () => {
    const reduce = { id: 'reduce', options: { reducers: ['last'] } }
    state.read = read()
    const m = await frame({ panel: { ...panel, transforms: [reduce] } })
    expect(m.text()).toContain('dashboards.panel.noTimeField')
    expect(m.find('panel-empty-table')).not.toBeNull()
    await mounted?.unmount()
    const timeline = await frame({ panel: { ...panel, kind: 'state-timeline', transforms: [reduce] } })
    expect(timeline.text()).toContain('dashboards.panel.noTimeFieldKeep')
    expect(timeline.find('panel-empty-table')).toBeNull()
    await mounted?.unmount()
    expect((await frame()).text()).not.toContain('noTimeField')
  })

  it('PX-K1: a required variable with an empty list names that, not choose above', async () => {
    state.read = read({ result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false } })
    const empty = { name: 'ns', kind: 'query', multi: false, value: [], text: [], options: [], unchosen: true }
    const m = await frame({
      panel: { ...panel, queries: [{ refId: 'A', expr: 'up{namespace="$ns"}' }] },
      ctx: { cluster: 'kind-a', fromMs: 0, toMs: 3_600_000, scope: { variables: [empty], fromMs: 0, toMs: 3_600_000 } },
    })
    expect(m.text()).toContain('dashboards.panel.skippedVariableNoOptions')
    expect(m.text()).not.toContain('dashboards.panel.skippedVariableUnchosen')
  })

  it('S5: a slow read with a way to cancel has the header\'s Cancel, which cancels it', async () => {
    const cancel = vi.fn()
    state.slow = true
    state.read = read({ refreshing: true, cancel })
    const m = await frame()
    await m.click(m.find('panel-cancel'))
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('S5: no Cancel for a read that is not slow or has nothing to cancel', async () => {
    state.slow = false
    state.read = read({ refreshing: true, cancel: () => undefined })
    expect((await frame()).find('panel-cancel')).toBeNull()
    await mounted?.unmount()
    state.slow = true
    state.read = read({ refreshing: true })
    expect((await frame()).find('panel-cancel')).toBeNull()
  })
})

describe('the panel frame in the alarm-only view', () => {
  const withSteps = { kind: 'stat', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }], fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 5, color: 'state-crit' }] } } } as unknown as Panel
  const section = async (values: number[], only: boolean) => {
    state.read = read({ result: { ...result, frames: [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values }] } })
    mounted = await mount(createElement(MemoryRouter, null, createElement(AlarmOnlyContext.Provider, { value: only }, createElement(PanelFrame, {
      name: 'p1', panel: withSteps, title: 'CPU', ctx: { cluster: 'kind-a', fromMs: 0, toMs: 3_600_000, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
    } as never))))
    return mounted.find('dashboard-panel')
  }

  it('S11: dims a panel with no series past its first step, keeps one past it sharp, and dims nothing when the view is off', async () => {
    expect((await section([1, 2], true))?.attributes.class).toContain('opacity-40')
    await mounted?.unmount()
    const sharp = await section([1, 9], true)
    expect(sharp?.attributes.class).not.toContain('opacity-40')
    expect(sharp?.attributes['data-alarm']).toBe('on')
    await mounted?.unmount()
    const off = await section([1, 2], false)
    expect(off?.attributes.class).not.toContain('opacity-40')
    expect(off?.attributes['data-alarm']).toBeUndefined()
  })
})

describe('the queries shown in a panel', () => {
  it('are held to a height of their own under fit height, where a share of the panel would follow the text', async () => {
    state.read = read({ result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false } })
    const m = await frame()
    await m.click(m.find('panel-notice-queries'))
    // a fit height panel is measured with no height of its own, so 40% of it would hold nothing back (FitHeight.tsx)
    expect(m.find('panel-notes')?.attributes.class).toContain('[[data-fit-height]_&]:max-h-48')
  })
})
