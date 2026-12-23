import { describe, expect, it } from 'vitest'

// The automatic refresh reaches the panels one after another, not at once: the delay of each by its place on the
// screen, and the range a panel reads with after a tick, after a person's own change, and when the refresh is off.

import { act, createElement } from 'react'

import { mount } from './renderTest'
import { MAX_SPREAD_MS, isRefreshTick, staggerDelay, useOnScreen, useStaggered } from './refreshStagger'

const ctx = (toMs: number, over: Partial<{ range: string; live: boolean; spanMs: number }> = {}) => ({ fromMs: toMs - (over.spanMs ?? 3_600_000), toMs, range: over.range ?? 'now-1h|now', live: over.live ?? true })

describe('the share of the spread', () => {
  it('is half the period at most 5 s, divided by the panels on the screen and taken by place', async () => {
    const One = ({ name }: { name: string }) => { useOnScreen('d', name, true); return null }
    const m = await mount(createElement('div', null, ...['a', 'b', 'c', 'd', 'e'].map((n) => createElement(One, { key: n, name: n }))))
    expect([0, 1, 2, 3, 4].map((i) => staggerDelay('d', 'abcde'[i], 10_000))).toEqual([0, 1000, 2000, 3000, 4000])
    expect(staggerDelay('d', 'e', 60_000)).toBe(Math.round((MAX_SPREAD_MS / 5) * 4))
    expect(staggerDelay('d', 'zz', 10_000)).toBe(0)
    expect(staggerDelay('other', 'a', 10_000)).toBe(0)
    expect(staggerDelay('d', 'e', undefined)).toBe(0)
    await m.unmount()
  })
})

describe('the range a panel reads with', () => {
  it('is the new one after the delay for a tick, at once for a person\'s change, and at once with no delay or no refresh', async () => {
    const seen: number[] = []
    const Probe = ({ c, delay }: { c: ReturnType<typeof ctx>; delay: number }) => { seen.push(useStaggered(c, delay).toMs); return null }
    const m = await mount(createElement(Probe, { c: ctx(1000), delay: 150 }))
    await m.render(createElement(Probe, { c: ctx(2000), delay: 150 }))
    expect(seen.at(-1)).toBe(1000)
    await act(async () => { await new Promise((r) => setTimeout(r, 400)) })
    expect(seen.at(-1)).toBe(2000)
    await m.render(createElement(Probe, { c: ctx(5000, { range: 'now-6h|now', spanMs: 6 * 3_600_000 }), delay: 150 }))
    expect(seen.at(-1)).toBe(5000)
    await m.render(createElement(Probe, { c: ctx(6000, { range: 'now-6h|now', spanMs: 6 * 3_600_000, live: false }), delay: 150 }))
    expect(seen.at(-1)).toBe(6000)
    await m.render(createElement(Probe, { c: ctx(7000, { range: 'now-6h|now', spanMs: 6 * 3_600_000 }), delay: 0 }))
    expect(seen.at(-1)).toBe(7000)
    await m.unmount()
  })

  it('knows a tick by the same range as written, the same length and the refresh on', () => {
    expect(isRefreshTick(ctx(1000), ctx(2000))).toBe(true)
    expect(isRefreshTick(ctx(1000), ctx(2000, { range: 'x' }))).toBe(false)
    expect(isRefreshTick(ctx(1000), ctx(2000, { spanMs: 5 }))).toBe(false)
    expect(isRefreshTick(ctx(1000), ctx(2000, { live: false }))).toBe(false)
    expect(isRefreshTick(ctx(1000), ctx(1000))).toBe(false)
  })
})
