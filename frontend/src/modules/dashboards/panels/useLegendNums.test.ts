import { afterEach, describe, expect, it, vi } from 'vitest'

// The legend's value columns are reduced when the answer or the calculations change and not at each render the pointer's
// moving makes (the panel renders once for every cell the pointer crosses). Run in react-dom with a few DOM parts (fakeDom.ts).

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { FakeNode } from './fakeDom'
import { useLegendNums } from './useLegendNums'

let root: Root | null = null
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

const calls: string[] = []
const reducer = (values: (number | null)[], calc: string) => { calls.push(calc); return calc === 'max' ? Math.max(...(values as number[])) : values.length }
const got: (number | null)[][][] = []

function Probe({ series, calcs, tick }: { series: { values: (number | null)[] }[]; calcs: string[]; tick: number }) {
  void tick
  got.push(useLegendNums(series, calcs, reducer))
  return null
}

async function render(series: { values: (number | null)[] }[], calcs: string[], tick: number) {
  await act(async () => { root!.render(createElement(Probe, { series, calcs, tick })) })
}

describe('the legend values of a time series', () => {
  it('are reduced once per series and calculation, however often the panel renders', async () => {
    root = createRoot((document as unknown as { container: () => FakeNode }).container() as unknown as Element)
    calls.length = 0
    const series = [{ values: [1, 5, 2] }, { values: [4, 3] }]
    await render(series, ['max', 'count'], 0)
    expect(calls).toHaveLength(4)
    expect(got.at(-1)).toEqual([[5, 3], [4, 2]])
    // forty pointer moves: the panel renders forty times with the same answer and a calculations list made again each time
    for (let i = 1; i <= 40; i++) await render(series, ['max', 'count'], i)
    expect(calls).toHaveLength(4)
  })

  it('are reduced again for another answer or other calculations', async () => {
    root = createRoot((document as unknown as { container: () => FakeNode }).container() as unknown as Element)
    calls.length = 0
    const series = [{ values: [1, 5, 2] }]
    await render(series, ['max'], 0)
    expect(calls).toHaveLength(1)
    await render([{ values: [7] }], ['max'], 1)
    expect(calls).toHaveLength(2)
    expect(got.at(-1)).toEqual([[7]])
    await render([{ values: [7] }], ['max', 'count'], 2)
    expect(calls).toHaveLength(4)
  })

  it('make no number when no calculation is asked', async () => {
    root = createRoot((document as unknown as { container: () => FakeNode }).container() as unknown as Element)
    calls.length = 0
    await render([{ values: [1] }], [], 0)
    expect(calls).toHaveLength(0)
    expect(got.at(-1)).toEqual([[]])
  })
})
