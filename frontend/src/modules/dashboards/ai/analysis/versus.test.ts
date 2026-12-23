import { afterEach, describe, expect, it, vi } from 'vitest'

// The words are read from the key with the values put in, so what the card hands on can be read as numbers.
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key) }) }))
vi.mock('../../strings', () => ({}))
vi.mock('@/services/api/client', () => ({
  client: { post: async () => ({ data: { window: [0, 60, 60], reads: 2, notes: [], queries: [{ ref_id: 'A', before: 0.0001, after: 0.0004, delta: 0.0003, top: [{ series: 'x', before: 0.0001, after: 0.0004, delta: 0.0003, share: 1 }] }] } }) },
}))
vi.mock('@/components/ModalFrame', () => ({ ModalFrame: (p: { children?: unknown; footer?: unknown }) => [p.children, p.footer] }))
vi.mock('@/components/CustomDropdown', async () => {
  const { createElement: h } = await import('react')
  return {
    default: (p:{ options: Array<{ value: string; label: string }>; value: string; testId?: string }) =>
      h('div', { 'data-testid': p.testId, 'data-count': p.options.length }, p.options.find((o) => o.value === p.value)?.label),
  }
})

import { createElement } from 'react'

import { mount, type Mounted } from '../../renderTest'
import { CompareCard, TrendCard, VersusCard } from './CompareCard'
import type { AnalysisSeries } from './types'
import { byDistance, CHOICES, versusRest } from './versus'

const series = (name: string, values: (number | null)[]): AnalysisSeries => ({ name, times: values.map((_, i) => 60 * i), values })
const group = [series('a', [1, 1, 1]), series('b', [2, 2, 2]), series('c', [3, 3, 3]), series('d', [4, 4, 4]), series('far', [40, null, 60])]

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('one series against the rest', () => {
  it('gives its mean against the others\' median, spread, rank and range at each time', () => {
    expect(versusRest(group, 4)).toEqual({ series: 'far', level: 50, others: 4, median: 2.5, q1: 1.75, q3: 3.25, low: 1, high: 4, rank: 1, outlier: 'high', compared: 2, above: 2, below: 0, gaps: 1 })
    expect(versusRest(group, 0)).toMatchObject({ series: 'a', rank: 5, below: 3, above: 0, outlier: null, gaps: 0 })
  })

  it('lists the farthest from the median first and leaves out a series with no value', () => {
    expect(byDistance([...group, series('none', [null, null, null])]).slice(0, 1)).toEqual([4])
    expect(byDistance([...group, series('none', [null])])).toHaveLength(5)
  })

  it('has nothing to say with one series, with no value or with others that have none', () => {
    expect(versusRest([group[0]], 0)).toBeNull()
    expect(versusRest([group[0], series('n', [null])], 1)).toBeNull()
    expect(versusRest([group[0], series('n', [null])], 0)).toBeNull()
  })

  it('counts only the times another series has a value at', () => {
    expect(versusRest([series('x', [5, 5]), series('y', [1, null])], 0)).toMatchObject({ compared: 1, above: 1 })
  })

  it('keeps two series of one name apart', () => {
    const same = [...group.slice(0, 4), series('a', [50, 50, 50])]
    expect(versusRest(same, 4)?.outlier).toBe('high')
    expect(versusRest(same, 0)?.outlier).toBeNull()
  })
})

describe('small values on the other analysis cards', () => {
  it('writes the range comparison in the panel unit, not as 0', async () => {
    mounted = await mount(createElement(CompareCard, { input: { cluster: 'kind-a', dashboardId: 'd', requests: [] }, title: 'CPU', writing: () => ({ unit: 'percentunit' }), onClose: () => {} }))
    for (let i = 0; i < 5; i++) await mounted.settle()
    expect(mounted.find('compare-query')?.textContent).toContain('"before":"0.0100%","after":"0.0400%","delta":"0.0300%"')
    expect(mounted.find('compare-top')?.textContent).toContain('"after":"0.0400%"')
  })

  it('writes an outlier\'s level as it is', async () => {
    mounted = await mount(createElement(TrendCard, { trends: { trends: [], outliers: [{ series: 'x', direction: 'high', level: 0.0004 }] } as never, title: 'CPU', onClose: () => {} }))
    expect(mounted.find('outlier-row')?.textContent).toContain('"level":"0.000400"')
  })
})

describe('the card', () => {
  it('opens on the farthest series and asks with the computed numbers', async () => {
    const onAsk = vi.fn()
    mounted = await mount(createElement(VersusCard, { series: group, title: 'CPU', onAsk, onClose: () => {} }))
    expect(mounted.find('versus-pick')?.textContent).toBe('far')
    expect(mounted.find('versus-rows')?.textContent).toContain('"level":"50"')
    expect(mounted.find('versus-find')).toBeNull()
    await mounted.click(mounted.find('analysis-ask'))
    expect(onAsk.mock.calls[0][0]).toContain('dashboards.analysis.versusAsk')
    expect(onAsk.mock.calls[0][0]).toContain('"series":"far","level":"50"')
    expect(onAsk.mock.calls[0][0]).toContain('"median":"2.5"')
    expect(onAsk.mock.calls[0][0]).not.toContain('versusUnit')
  })

  it('writes small values in the panel unit and hands the draft the numbers themselves', async () => {
    const onAsk = vi.fn()
    const small = [series('a', [0.0001, 0.0001]), series('b', [0.0002, 0.0002]), series('far', [0.0004, 0.0004])]
    mounted = await mount(createElement(VersusCard, { series: small.map((s) => ({ ...s, unit: 'percentunit' })), title: 'CPU', onAsk, onClose: () => {} }))
    const shown = mounted.find('versus-rows')?.textContent ?? ''
    expect(shown).toContain('"level":"0.0400%"')
    await mounted.click(mounted.find('analysis-ask'))
    expect(onAsk.mock.calls[0][0]).toContain('"level":"0.0004"')
    expect(onAsk.mock.calls[0][0]).toContain('"low":"0.0001"')
    expect(onAsk.mock.calls[0][0]).toContain('dashboards.analysis.versusUnit {"unit":"percentunit"')
  })

  it('says how many series past the limit are not compared, on the card and in the draft', async () => {
    const onAsk = vi.fn()
    mounted = await mount(createElement(VersusCard, { series: group, title: 'CPU', moreSeries: 300, onAsk, onClose: () => {} }))
    expect(mounted.find('versus-more')?.textContent).toContain('"count":300')
    await mounted.click(mounted.find('analysis-ask'))
    expect(onAsk.mock.calls[0][0]).toContain('versusMore {"count":300}')
  })

  it('keeps the series it shows when a new read puts another one farther out', async () => {
    mounted = await mount(createElement(VersusCard, { series: group, title: 'CPU', onClose: () => {} }))
    const next = [series('new', [900, 900, 900]), ...group]
    await mounted.render(createElement(VersusCard, { series: next, title: 'CPU', onClose: () => {} }))
    expect(mounted.find('versus-pick')?.textContent).toBe('far')
  })

  it('says no value, not one series, when no series has any', async () => {
    mounted = await mount(createElement(VersusCard, { series: [series('a', [null]), series('b', [null])], title: 'CPU', onClose: () => {} }))
    expect(mounted.find('versus-none')?.textContent).toBe('dashboards.analysis.versusNoValue')
  })

  it('counts the times a series of the same query has and this one lacks', () => {
    const at = (name: string, times: number[], ref: string): AnalysisSeries => ({ name, ref, times, values: times.map(() => 1) })
    const whole = [0, 1, 2, 3, 4].map((i) => i * 60)
    expect(versusRest([at('short', [0, 60], 'A'), at('whole', whole, 'A'), at('other', [...whole, 999], 'B')], 0)?.gaps).toBe(3)
  })

  it('says so with one series and offers no question', async () => {
    mounted = await mount(createElement(VersusCard, { series: [group[0]], title: 'CPU', onAsk: vi.fn(), onClose: () => {} }))
    expect(mounted.find('versus-none')?.textContent).toBe('dashboards.analysis.versusAlone')
    expect(mounted.find('analysis-ask')).toBeNull()
  })

  it('lists a bounded number of many series and finds one by name', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => series(`pod-${i}`, [i, i]))
    mounted = await mount(createElement(VersusCard, { series: many, title: 'CPU', onClose: () => {} }))
    expect(mounted.find('versus-listed')?.textContent).toContain(`"shown":${CHOICES},"total":1000`)
    expect(Number(mounted.find('versus-pick')?.attributes['data-count'])).toBeLessThanOrEqual(CHOICES + 1)
    await mounted.change(mounted.find('versus-find'), 'pod-500')
    expect(mounted.find('versus-listed')?.textContent).toContain('"shown":1,"total":1')
  })
})
