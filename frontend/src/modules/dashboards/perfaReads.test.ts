import { afterEach, describe, expect, it, vi } from 'vitest'

// The read-saving parts with their real hooks: a press of Refresh is read at once while an automatic tick waits and is
// read once, the shared width is the widest drawing's and is worked out again when one goes, the step a stat is read
// with is raised only a little, and the far look of the screen. The store's read is a stand-in.

const calls = vi.hoisted(() => ({ ends: [] as number[] }))

vi.mock('./queries', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  runRequest: async (r: { end: number }) => { calls.ends.push(r.end); return { frames: [], moreSeries: 0, logs: [], logsTruncated: false } },
}))

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from './renderTest'
import { panelRequests, type PanelContext, type PanelRequest } from './queries'
import { stepFloor } from './interval'
import { useStaggered } from './refreshStagger'
import { usePanelResult } from './usePanelResult'
import { sharedWidthKey, usePublishWidth, useSharedWidth } from './sharedWidth'
import { FAR_MARGIN, useFarScreen } from './farScreen'
import type { Panel } from './model'

type Entry = { isIntersecting: boolean }
const observers: Array<{ cb: (entries: Entry[]) => void; options?: { rootMargin?: string } }> = []
class FakeObserver {
  constructor(cb: (entries: Entry[]) => void, options?: { rootMargin?: string }) { observers.push({ cb, options }) }
  observe() {}
  disconnect() {}
}
vi.stubGlobal('IntersectionObserver', FakeObserver)

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  observers.length = 0
  calls.ends = []
})

const request = (end: number): PanelRequest => ({ kind: 'prometheus', refId: 'A', cluster: 'c1', instant: false, legend: '', interval: '30s', expr: 'up', start: end - 3600, end, step: 30 } as unknown as PanelRequest)
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

describe('the range a panel reads after a press of Refresh and after a tick', () => {
  const ctx = (toMs: number) => ({ fromMs: toMs - 3_600_000, toMs, range: 'now-1h|now', live: true })
  const Probe = ({ toMs, own }: { toMs: number; own: string }) => { const c = useStaggered(ctx(toMs), 150, own); usePanelResult([request(c.toMs / 1000)], true, 'v'); return null }
  const draw = (qc: QueryClient, toMs: number, own: string) => createElement(QueryClientProvider, { client: qc }, createElement(Probe, { toMs, own }))

  it('reads the pressed range at once and once, while a tick waits its turn and is then read once', async () => {
    const qc = new QueryClient()
    mounted = await mount(draw(qc, 1_000_000, '0'))
    await mounted.settle()
    expect(calls.ends).toEqual([1000])
    await mounted.render(draw(qc, 1_030_000, '0'))
    await mounted.settle()
    expect(calls.ends).toEqual([1000])
    await wait(400)
    await mounted.settle()
    expect(calls.ends).toEqual([1000, 1030])
    await mounted.render(draw(qc, 1_060_000, '1'))
    await mounted.settle()
    expect(calls.ends).toEqual([1000, 1030, 1060])
    await wait(400)
    await mounted.settle()
    expect(calls.ends).toEqual([1000, 1030, 1060])
  })
})

describe('the width a shared query is read with', () => {
  it('is the widest drawing of the source panel while they are mounted, and worked out again when one goes', async () => {
    const seen: Array<number | undefined> = []
    const key = sharedWidthKey('d', 'a')
    const Draw = ({ w }: { w: number }) => { usePublishWidth(key, w); return null }
    const Probe = () => { seen.push(useSharedWidth(key)); return null }
    const tree = (...widths: number[]) => createElement('div', null, createElement(Probe), ...widths.map((w, i) => createElement(Draw, { key: i, w })))
    mounted = await mount(tree(400, 900))
    await mounted.settle()
    expect(seen.at(-1)).toBe(900)
    await mounted.render(tree(900, 400))
    await mounted.settle()
    expect(seen.at(-1)).toBe(900)
    await mounted.render(tree(400))
    await mounted.settle()
    expect(seen.at(-1)).toBe(400)
    await mounted.render(tree())
    await mounted.settle()
    expect(seen.at(-1)).toBeUndefined()
  })
})

describe('the step a stat is read with', () => {
  const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
  const ctx = (hours: number, widthPx: number): PanelContext => ({
    cluster: 'kind-a', fromMs: TO - hours * 3_600_000, toMs: TO, widthPx, scope: { variables: [], fromMs: TO - hours * 3_600_000, toMs: TO }, utcOffsetSec: 0,
  })
  const stat = (instant: boolean): Panel => ({ kind: 'stat', title: 's', queries: [{ refId: 'A', expr: 'up', instant }] } as unknown as Panel)
  const stepOf = (p: Panel, c: PanelContext) => (panelRequests(p, c)[0] as unknown as { step: number }).step

  it('is raised to the next step of the table only when that is within one and a half times the width asked, and else is the width asked', () => {
    expect(stepFloor(100_000_000_000n)).toBe(120_000_000_000n)
    expect(stepFloor(121_000_000_000n)).toBe(180_000_000_000n)
    expect(stepFloor(145_000_000_000n)).toBe(180_000_000_000n)
    expect(stepFloor(158_693_000_000_000n)).toBe(172_800_000_000_000n)
    expect(stepFloor(60_000_000_000n)).toBe(60_000_000_000n)
    expect(stepFloor(5_000_000_000n)).toBe(5_000_000_000n)
    expect(stepFloor(9_000_000_000_000_000n)).toBe(9_000_000_000_000_000n)
    for (let s = 1; s <= 100_000; s += 7) expect(stepFloor(BigInt(s) * 1_000_000_000n)).toBeLessThanOrEqual(BigInt(s) * 1_500_000_000n)
  })

  it('shows in the request: 6 h at 180 px reads with 180 s, not 300 s', () => {
    expect(stepOf(stat(false), ctx(6, 180))).toBe(180)
  })

  it('gives widths a few pixels apart the same request, three at most from 300 to 400 px, for 1 h to 7 d', () => {
    for (const hours of [1, 3, 6, 12, 24, 168]) {
      const steps = new Set<number>()
      for (let w = 300; w <= 400; w++) steps.add(stepOf(stat(false), ctx(hours, w)))
      expect(steps.size).toBeLessThanOrEqual(3)
    }
  })

  it('is no floor at all for an instant query', () => {
    expect(stepOf(stat(true), ctx(6, 180))).toBeLessThan(180)
  })
})

describe('a panel more than two screens away', () => {
  it('is far once its last look says it is outside two screens, and not far again on coming back', async () => {
    const seen: boolean[] = []
    const Probe = () => {
      const ref = { current: null as Element | null }
      return createElement('div', { ref: (el: Element | null) => { ref.current = el } }, createElement(Look, { ref }))
    }
    const Look = ({ ref }: { ref: { current: Element | null } }) => { seen.push(useFarScreen(ref)); return null }
    mounted = await mount(createElement(Probe))
    await mounted.settle()
    expect(seen.at(-1)).toBe(false)
    expect(observers.at(-1)?.options?.rootMargin).toBe(FAR_MARGIN)
    expect(FAR_MARGIN).toBe('200% 0px')
    await act(async () => { observers.at(-1)?.cb([{ isIntersecting: false }]) })
    await mounted.settle()
    expect(seen.at(-1)).toBe(true)
    await act(async () => { observers.at(-1)?.cb([{ isIntersecting: false }, { isIntersecting: true }]) })
    await mounted.settle()
    expect(seen.at(-1)).toBe(false)
  })
})
