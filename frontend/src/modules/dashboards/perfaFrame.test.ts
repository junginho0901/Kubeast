import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The lines that join the panel frame to the read-saving parts (away from the screen, the spread of an automatic
// refresh, the reading width, the shared width, the far drawing): each is held by what the frame does with it. The
// near/far answers, the read and the bodies are stand-ins; the frame, the settle timer and the width board are real.

const state = vi.hoisted(() => ({
  near: true,
  far: false,
  width: 800,
  refreshing: false,
  result: null as unknown,
  reads: [] as Array<{ expr: string; end: number; step: number; enabled: boolean }>,
  bodies: 0,
  dirty: false,
  hidden: false,
  told: {} as Record<string, Record<string, unknown>>,
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, state.near],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, state.width],
}))
vi.mock('./farScreen', () => ({ useFarScreen: () => state.far }))
vi.mock('./usePanelResult', () => ({
  usePanelResult: (requests: Array<{ expr?: string; end?: number; step?: number }>, enabled: boolean) => {
    const r = requests[0]
    if (r) state.reads.push({ expr: r.expr ?? '', end: r.end ?? 0, step: r.step ?? 0, enabled })
    return { result: state.result, loading: false, refreshing: state.refreshing, unavailable: false }
  },
}))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./panels/bodies', async () => {
  const { useEffect } = await import('react')
  // one component for every kind: a new function on each look would be a new component on each render
  const Body = (props: { onSelf?: (s: unknown) => void; onVisible?: (v: unknown) => void; onDirty?: (d: boolean) => void }) => {
    state.bodies++
    useEffect(() => {
      props.onSelf?.({ state: 'shown', items: 3 })
      props.onDirty?.(state.dirty)
      if (state.hidden) props.onVisible?.({ shown: 1, of: 2 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return null
  }
  return { PANEL_BODIES: new Proxy({}, { get: () => Body }) }
})

import { createElement, act } from 'react'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import PanelFrame from './PanelFrame'
import { sharedWidthKey, usePublishWidth, useSharedWidth } from './sharedWidth'
import type { Panel } from './model'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  Object.assign(state, { near: true, far: false, width: 800, refreshing: false, result: null, reads: [], bodies: 0, dirty: false, hidden: false, told: {} })
})

const result = { frames: [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [1, 2] }], moreSeries: 0, logs: [], logsTruncated: false }
const series = (expr: string, kind = 'timeseries'): Panel => ({ kind, title: expr, queries: [{ refId: 'A', expr }] } as unknown as Panel)
const HOUR = 3_600_000
const ctxAt = (toMs: number, over: Record<string, unknown> = {}, span = HOUR) => ({
  cluster: 'c1', fromMs: toMs - span, toMs, range: `now-${span / HOUR}h|now`, live: true, refreshMs: 10_000, dashboard: 'd',
  scope: { variables: [], fromMs: toMs - span, toMs }, ...over,
})
const tell = (name: string, s: Record<string, unknown> | null) => { if (s) state.told[name] = s }
const frame = (name: string, panel: Panel, ctx: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  createElement(PanelFrame, { name, panel, title: name, ctx, tell, ...extra } as never)
const page = (...els: ReturnType<typeof frame>[]) => createElement(MemoryRouter, null, ...els)
const lastEnd = (expr: string) => state.reads.filter((r) => r.expr.startsWith(expr)).at(-1)?.end
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

describe('what the frame tells the chat of a panel away from the screen', () => {
  it('is not_read for a panel that is away with a read due (the range moved on), and the answer it holds while none is due', async () => {
    state.result = result
    mounted = await mount(page(frame('p1', series('up'), ctxAt(HOUR))))
    await mounted.settle()
    expect(state.told.p1.state).toBe('shown')
    state.near = false
    state.refreshing = true
    await mounted.render(page(frame('p1', series('up'), ctxAt(HOUR + 30_000))))
    await mounted.settle()
    expect(state.told.p1.state).toBe('not_read')
    state.refreshing = false
    await mounted.render(page(frame('p1', series('up'), ctxAt(HOUR + 30_000))))
    await mounted.settle()
    expect(state.told.p1.state).toBe('shown')
  })

  it('is not_read for a list panel that reads for itself while it is away, though it holds its rows', async () => {
    mounted = await mount(page(frame('l1', series('x', 'alertlist'), ctxAt(HOUR))))
    await mounted.settle()
    expect(state.told.l1.state).toBe('shown')
    state.near = false
    await mounted.render(page(frame('l1', series('x', 'alertlist'), ctxAt(HOUR))))
    await mounted.settle()
    expect(state.told.l1.state).toBe('not_read')
  })
})

describe('the drawing of a panel that has been near the screen', () => {
  it('stays while it is away and is not drawn at all for a panel that never was near', async () => {
    state.result = result
    mounted = await mount(page(frame('p1', series('up'), ctxAt(HOUR))))
    await mounted.settle()
    expect(mounted.find('panel-waiting')).toBeNull()
    state.near = false
    await mounted.render(page(frame('p1', series('up'), ctxAt(HOUR))))
    await mounted.settle()
    expect(mounted.find('panel-waiting')).toBeNull()
    expect(state.reads.at(-1)?.enabled).toBe(false)
    await mounted.unmount()
    mounted = await mount(page(frame('p2', series('up'), ctxAt(HOUR))))
    await mounted.settle()
    expect(mounted.find('panel-waiting')).not.toBeNull()
  })

  it('is let go more than two screens away, with a place of its own, and drawn again on coming back, with no read for it', async () => {
    state.result = result
    mounted = await mount(page(frame('p1', series('up'), ctxAt(HOUR))))
    await mounted.settle()
    const drawn = state.bodies
    expect(drawn).toBeGreaterThan(0)
    const first = state.reads.length
    state.near = false
    state.far = true
    await mounted.render(page(frame('p1', series('up'), ctxAt(HOUR))))
    await mounted.settle()
    expect(mounted.find('panel-far')).not.toBeNull()
    expect(state.bodies).toBe(drawn)
    state.far = false
    await mounted.render(page(frame('p1', series('up'), ctxAt(HOUR))))
    await mounted.settle()
    expect(mounted.find('panel-far')).toBeNull()
    expect(state.bodies).toBeGreaterThan(drawn)
    expect(state.reads.slice(first).every((r) => !r.enabled)).toBe(true)
  })
})

describe('a far panel whose viewer has chosen something in it', () => {
  const away = async () => {
    state.result = result
    mounted = await mount(page(frame('p1', series('up'), ctxAt(HOUR))))
    await mounted.settle()
    state.near = false
    state.far = true
    await mounted.render(page(frame('p1', series('up'), ctxAt(HOUR))))
    await mounted.settle()
  }

  it('is not let go while its body says it holds a choice (a sort, a filter, a page)', async () => {
    state.dirty = true
    await away()
    expect(mounted?.find('panel-far')).toBeNull()
  })

  it('is not let go while a series of its legend is hidden', async () => {
    state.hidden = true
    await away()
    expect(mounted?.find('panel-far')).toBeNull()
  })

  it('is let go when the viewer has chosen nothing', async () => {
    await away()
    expect(mounted?.find('panel-far')).not.toBeNull()
  })
})

describe('the range the frame reads with', () => {
  const two = (toMs: number, over: Record<string, unknown> = {}) => page(
    frame('a', series('a_up'), ctxAt(toMs, over)),
    frame('b', series('b_up'), ctxAt(toMs, over)),
  )

  it('is the new one at once for the first panel on the screen and after its spread for the next, for an automatic tick', async () => {
    mounted = await mount(two(HOUR))
    await mounted.settle()
    const before = lastEnd('b_up')
    expect(before).toBeGreaterThan(0)
    await mounted.render(two(HOUR + 60_000))
    expect(lastEnd('a_up')).not.toBe(before)
    expect(lastEnd('b_up')).toBe(before)
  })

  it('is the new one at once for every panel on a press of Refresh and on another variable value', async () => {
    mounted = await mount(two(HOUR, { press: 0 }))
    await mounted.settle()
    const before = lastEnd('b_up')
    await mounted.render(two(HOUR + 60_000, { press: 1 }))
    expect(lastEnd('b_up')).not.toBe(before)
    const pressed = lastEnd('b_up')
    const variable = { name: 'ns', kind: 'custom', value: ['x'], text: ['x'], options: [] }
    await mounted.render(two(HOUR + 120_000, { press: 1, scope: { variables: [variable], fromMs: 0, toMs: 0 } }))
    expect(lastEnd('b_up')).not.toBe(pressed)
  })

  it('is the new one at once for every panel when the viewer filters a value or turns a panel\'s ad hoc filters off', async () => {
    mounted = await mount(two(HOUR))
    await mounted.settle()
    const before = lastEnd('b_up')
    await mounted.render(two(HOUR + 60_000, { adhoc: [{ key: 'ns', operator: '=', value: 'x' }] }))
    expect(lastEnd('b_up')).not.toBe(before)
  })
})

describe('the width the frame reads with', () => {
  const DAY = 24 * HOUR
  const one = () => page(frame('w', series('w_up'), ctxAt(DAY, {}, DAY)))

  it('is the width once it has held still: a width dragged to another is read after the settle time, not before', async () => {
    mounted = await mount(one())
    await mounted.settle()
    const first = state.reads.at(-1)?.step
    state.width = 400
    await mounted.render(one())
    expect(state.reads.at(-1)?.step).toBe(first)
    await wait(400)
    expect(state.reads.at(-1)?.step).not.toBe(first)
  })

  it('is the width the source panel tells for a panel that shares its query, its own width without one', async () => {
    const shared = { kind: 'timeseries', title: 'c', queries: [{ refId: 'A', expr: 'c_up', ext: { sharedFrom: { panel: 'src', refId: 'A' } } }] } as unknown as Panel
    const Source = () => { usePublishWidth(sharedWidthKey('d', 'src'), 400); return null }
    const alone = page(frame('c', shared, ctxAt(DAY, {}, DAY)))
    mounted = await mount(alone)
    await mounted.settle()
    const own = state.reads.at(-1)?.step
    await mounted.unmount()
    mounted = await mount(createElement(MemoryRouter, null, createElement(Source), frame('c', shared, ctxAt(DAY, {}, DAY))))
    await mounted.settle()
    expect(state.reads.at(-1)?.step).not.toBe(own)
  })

  it('is told to the others by a drawn panel, and not by a stat, which shares nothing', async () => {
    const seen: Array<number | undefined> = []
    const Probe = () => { seen.push(useSharedWidth(sharedWidthKey('d', 'a'))); return null }
    mounted = await mount(createElement(MemoryRouter, null, createElement(Probe), frame('a', series('a_up', 'stat'), ctxAt(HOUR))))
    await mounted.settle()
    expect(seen.at(-1)).toBeUndefined()
    await mounted.unmount()
    seen.length = 0
    mounted = await mount(createElement(MemoryRouter, null, createElement(Probe), frame('a', series('a_up'), ctxAt(HOUR))))
    await mounted.settle()
    expect(seen.at(-1)).toBe(800)
  })
})

describe('what the view gives the frame', () => {
  const view = readFileSync(join(__dirname, 'DashboardViewPage.tsx'), 'utf8')
  it('the refresh period and the count of presses of Refresh reach every panel', () => {
    expect(view).toMatch(/refreshMs: refreshSecs \* 1000, press: pressed, nowMs/)
    expect(view).toMatch(/setNowMs\(Date\.now\(\)\)\s+setPressed\(\(n\) => n \+ 1\)/)
  })
})
