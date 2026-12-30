import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())
vi.mock('uplot', () => ({ default: class { static paths = {}; static tzDate = (d: Date) => d } }))
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('../screenHooks', () => ({ resolveColor: (c: string) => c, useForcedColors: () => false }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import CandlestickPanel from './CandlestickPanel'

// A candlestick draws again when the shared cursor moves: the other series are not sifted and thinned again then.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

describe('candlestick drawn again', () => {
  it('does not read the other series again', async () => {
    let reads = 0
    const times = Array.from({ length: 50 }, (_, i) => (i + 1) * 0.1)
    const of = (name: string, refId: string): Frame => ({ refId, name, labels: {}, times, values: times.map(() => 1) })
    const average = of('average', 'E')
    average.times = new Proxy(times, { get: (target, key) => { if (typeof key === 'string' && /^\d+$/.test(key)) reads++; return Reflect.get(target, key) as unknown } })
    const panel: Panel = { kind: 'candlestick', options: { includeAllFields: true, tooltip: { mode: 'multi' } } }
    const result = { frames: [of('open', 'A'), of('high', 'B'), of('low', 'C'), of('close', 'D'), average], moreSeries: 0, logs: [], logsTruncated: false }
    const node = () => createElement(I18nextProvider, { i18n }, createElement(CandlestickPanel, { panel, title: 't', result, fromMs: 0, toMs: 10_000 }))
    root = createRoot((document as unknown as { container: () => unknown }).container() as Element)
    await act(async () => { root!.render(node()) })
    expect(reads).toBeGreaterThan(0)
    reads = 0
    await act(async () => { root!.render(node()) })
    expect(reads).toBe(0)
  })
})
