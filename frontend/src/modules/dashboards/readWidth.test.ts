import { describe, expect, it } from 'vitest'

// What a panel's width does to its reads: a stat's step is a step of the rounded table, so a few pixels give one
// request; the reads take a width that has held still.

import { act, createElement } from 'react'

import { mount } from './renderTest'
import { panelRequests, requestKey, type PanelContext } from './queries'
import type { Panel } from './model'
import { roundStepUp } from './interval'
import { useSettled } from './useSettled'

const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
const ctx = (hours: number, widthPx: number): PanelContext => ({
  cluster: 'kind-a', fromMs: TO - hours * 3_600_000, toMs: TO, widthPx, scope: { variables: [], fromMs: TO - hours * 3_600_000, toMs: TO }, utcOffsetSec: 0,
})
const stat = { kind: 'stat', title: 's', queries: [{ refId: 'A', expr: 'up' }] } as unknown as Panel

describe('a stat panel read at widths a pixel apart', () => {
  it('sends few requests, never more points than its width, nor a step more than one and a half times the width asks for', () => {
    for (const hours of [1, 3, 6, 12, 24, 168]) {
      const keys = new Set<string>()
      for (let w = 300; w <= 400; w++) {
        const [r] = panelRequests(stat, ctx(hours, w))
        if (r.kind !== 'prometheus') throw new Error('not a range read')
        keys.add(JSON.stringify(requestKey(r)))
        expect(Math.floor((r.end - r.start) / r.step) + 1).toBeLessThanOrEqual(w)
        expect(r.step).toBeLessThanOrEqual(Math.ceil((hours * 3600) / (w - 1)) * 1.5)
      }
      expect(keys.size).toBeLessThanOrEqual(3)
    }
  })

  it('takes a step up to the table and leaves one past it as it was', () => {
    expect(roundStepUp(73_000_000_000n)).toBe(120_000_000_000n)
    expect(roundStepUp(61_000_000_000n)).toBe(120_000_000_000n)
    expect(roundStepUp(60_000_000_000n)).toBe(60_000_000_000n)
    expect(roundStepUp(99_999_999_999_999_999n)).toBe(99_999_999_999_999_999n)
  })
})

describe('the width a read takes', () => {
  it('is the first width at once and a width that was dragged only after it has held still', async () => {
    const out: number[] = []
    const Probe = ({ w }: { w: number }) => { out.push(useSettled(w, 80)); return null }
    const m = await mount(createElement(Probe, { w: 0 }))
    await m.render(createElement(Probe, { w: 500 }))
    expect(out.at(-1)).toBe(500)
    for (let w = 490; w > 400; w -= 10) await m.render(createElement(Probe, { w }))
    expect(out.at(-1)).toBe(500)
    await act(async () => { await new Promise((r) => setTimeout(r, 200)) })
    expect(out.at(-1)).toBe(410)
    await m.unmount()
  })
})
