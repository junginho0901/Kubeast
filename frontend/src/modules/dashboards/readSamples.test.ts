import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import { clearHeldReads } from './incremental'
import { panelRequests, runRequest, type PanelContext } from './queries'
import { queryCostText, type ReadCost } from './readCost'
import type { Panel } from './model'
import { addDashboardsStrings } from './strings'

// 5-8: what the store says it read for a range read, shown beside the time, and "unknown" when it does not say.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const adapter = client.defaults.adapter
beforeEach(clearHeldReads)
afterEach(() => {
  client.defaults.adapter = adapter
})

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const HOUR = 3_600_000
const ctx = (shift = 0): PanelContext => ({
  cluster: 'kind-a', fromMs: FROM + shift, toMs: FROM + HOUR + shift, widthPx: 600, scope: { variables: [], fromMs: FROM + shift, toMs: FROM + HOUR + shift }, utcOffsetSec: 0,
})
const cpu: Panel = { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))' }] }

function answering(samples: (call: number) => number | undefined): void {
  let call = 0
  client.defaults.adapter = async (config) => {
    const p = config.params as Record<string, number>
    const points = Array.from({ length: Math.floor((p.end - p.start) / p.step) + 1 }, (_, i) => ({ t: p.start + i * p.step, v: i }))
    const n = samples(call++)
    return { data: { available: true, results: [{ metric: { pod: 'a' }, points }], ...(n === undefined ? {} : { samples: n }) }, status: 200, statusText: 'OK', headers: {}, config }
  }
}

describe('the samples a store read', () => {
  it('are kept on the read\'s cost and summed over the reads a refresh took', async () => {
    answering((call) => (call === 0 ? 1000 : 40))
    const first = await runRequest(panelRequests(cpu, ctx())[0])
    expect(first.cost?.samples).toBe(1000)
    const second = await runRequest(panelRequests(cpu, ctx(30_000))[0])
    expect(second.cost?.askedPoints).toBeLessThan(second.cost?.wholePoints ?? 0)
    expect(second.cost?.samples).toBe(40)
  })

  it('are null, not 0, when the store says none', async () => {
    answering(() => undefined)
    const read = await runRequest(panelRequests(cpu, ctx())[0])
    expect(read.cost?.samples).toBeNull()
  })

  it('are said in the query line, and "not said" where the store does not say', () => {
    const t = i18n.t.bind(i18n)
    const cost = (over: Partial<ReadCost>): ReadCost => ({ refId: 'A', ms: 100, points: 100, series: 1, ...over })
    expect(queryCostText(t, cost({ samples: 1234567 }))).toContain('1,234,567 samples read by the store')
    expect(queryCostText(t, cost({ samples: null }))).toContain('the store does not say')
    expect(queryCostText(t, cost({}))).not.toContain('samples')
  })
})
