import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mount, type Mounted } from '@/testing/renderTest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
// counts the columns the panel itself looks up while it draws the other graphs' cursor (the snapping hook looks up its own)
const looked = vi.hoisted(() => ({ calls: 0 }))
vi.mock('./heatmapSelect', async (importActual) => {
  const actual = await importActual<Record<string, unknown>>()
  const columnOfSec = actual.columnOfSec as (...a: unknown[]) => unknown
  return { ...actual, columnOfSec: (...a: unknown[]) => { looked.calls += 1; return columnOfSec(...a) } }
})

import uPlot from 'uplot'
import type { Panel } from '../model'
import HeatmapPanel from './HeatmapPanel'
import { useSharedCursor } from './useSharedCursor'

// How the heatmap and the shared cursor hook are wired: a cursor moving inside one column draws nothing again, the
// heatmap's own pointer draws no cursor line of its own, and a hook given a snap keeps the snapped place.

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  looked.calls = 0
})

const act = async (f: () => void) => { const { act: a } = await import('react'); await a(async () => { f() }) }
const graphAt = (sec: number) => ({ cursor: { sync: { values: [sec, null] } } }) as unknown as uPlot
const pub = (key: string, src: uPlot) => uPlot.sync(key).pub('mousemove', src, 1, 1, 10, 10, 0)

const frame = (le: string) => ({ refId: 'A', name: le, labels: { le }, times: [0, 60, 120, 180], values: [1, 2, 3, 4] })
const heat = (syncKey: string) => createElement(HeatmapPanel, {
  panel: { kind: 'heatmap' } as Panel, title: 't', result: { frames: [frame('0.1'), frame('1')], moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 240_000, syncKey,
})

describe('the heatmap under another graph\'s cursor', () => {
  it('looks its column up again only when the cursor changes column, not for each place inside one', async () => {
    mounted = await mount(heat('hm-wire-snap'))
    await mounted.settle()
    await act(() => pub('hm-wire-snap', graphAt(61)))
    await act(() => pub('hm-wire-snap', graphAt(62)))
    const first = looked.calls
    expect(first).toBeGreaterThan(0)
    expect(mounted.props(mounted.find('heatmap-shared-cursor')).style).toMatchObject({ left: '37.5%' })
    await act(() => pub('hm-wire-snap', graphAt(100)))
    await act(() => pub('hm-wire-snap', graphAt(119)))
    expect(looked.calls).toBe(first)
    await act(() => pub('hm-wire-snap', graphAt(130)))
    expect(looked.calls).toBeGreaterThan(first)
    expect(mounted.props(mounted.find('heatmap-shared-cursor')).style).toMatchObject({ left: '62.5%' })
  })

  it('draws no cursor line for its own pointer, while the other graphs are told', async () => {
    mounted = await mount(heat('hm-wire-own'))
    await mounted.settle()
    const heard = vi.fn()
    const other = { pub: heard }
    uPlot.sync('hm-wire-own').sub(other as unknown as uPlot)
    const area = mounted.find('heatmap-area')
    const p = mounted.props(area) as Record<string, (e: unknown) => void>
    const b = { left: 0, top: 0, width: 400, height: 100 }
    await act(() => p.onPointerMove({ clientX: 150, clientY: 10, buttons: 0, button: 0, pointerId: 1, currentTarget: { getBoundingClientRect: () => b } }))
    uPlot.sync('hm-wire-own').unsub(other as unknown as uPlot)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(mounted.find('heatmap-shared-cursor')).toBeNull()
  })
})

describe('the shared cursor hook given a snap', () => {
  const seen: Array<number | null> = []
  let publish: (f: number | null) => void = () => undefined
  const Probe = (props: { syncKey: string; snap?: (f: number | null) => number | null }) => {
    const r = useSharedCursor(props.syncKey, 0, 100_000, props.snap)
    seen.push(r.frac)
    publish = r.publish
    return null
  }
  const half = (f: number | null) => (f === null ? null : 0.5)

  it('keeps the snapped place of another graph\'s cursor', async () => {
    seen.length = 0
    mounted = await mount(createElement(Probe, { syncKey: 'hm-hook-snap', snap: half }))
    await act(() => pub('hm-hook-snap', graphAt(25)))
    expect(seen[seen.length - 1]).toBe(0.5)
  })

  it('keeps its own pointer\'s place only when it has no snap', async () => {
    seen.length = 0
    mounted = await mount(createElement(Probe, { syncKey: 'hm-hook-own-snap', snap: half }))
    await act(() => publish(0.3))
    expect(seen[seen.length - 1]).toBeNull()
    await mounted.unmount()
    seen.length = 0
    mounted = await mount(createElement(Probe, { syncKey: 'hm-hook-own-plain' }))
    await act(() => publish(0.3))
    expect(seen[seen.length - 1]).toBe(0.3)
  })
})
