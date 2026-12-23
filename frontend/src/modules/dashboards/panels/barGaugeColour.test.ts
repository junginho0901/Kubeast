import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The colour a bar gauge row takes under a scheme that runs along the value, read from the panel it draws (dotdc "Global CPU
// Usage": lcd bars in continuous-GrYlRd over thresholds that would paint 90% green). valueToken is held in seriesOverrides.test.ts;
// this holds that the panel passes it the panel's colouring.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import { walk, type FakeNode } from './fakeDom'
import BarGaugePanel from './BarGaugePanel'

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

async function tokens(mode: string | undefined, values: number[]): Promise<string[]> {
  const container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const panel = {
    kind: 'bargauge', queries: [], options: { displayMode: 'lcd' },
    fieldDefaults: { ...(mode ? { color: { mode } } : {}), max: 100, thresholds: { mode: 'absolute', steps: [{ value: null, color: 'state-ok' }] } },
  } as unknown as Panel
  const frames = values.map((v, i) => ({ refId: 'A', name: `n${i}`, labels: {}, times: [100], values: [v] }))
  await act(async () => {
    root!.render(createElement(I18nextProvider, { i18n }, createElement(BarGaugePanel, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 1000 } as never)))
  })
  return walk(container).filter((n) => n.attributes['data-testid'] === 'bargauge-row').map((n) => n.attributes['data-token'])
}

describe('a bar gauge in a colour scheme that runs along the value', () => {
  it('colours 90% crit, 50% warn and 10% ok by where the value falls, not by the series number', async () => {
    expect(await tokens('continuous-GrYlRd', [90, 50, 10])).toEqual(['state-crit', 'state-warn', 'state-ok'])
  })

  it('colours by the threshold step where the panel says thresholds', async () => {
    expect(await tokens('thresholds', [90])).toEqual(['state-ok'])
  })
})
