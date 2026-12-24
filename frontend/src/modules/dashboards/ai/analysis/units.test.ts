import { afterEach, describe, expect, it, vi } from 'vitest'

// Each analysis card writes a series as its field has it on the panel: overrides, decimals, and no unit of the panel's
// for what the panel does not draw as read.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key) }) }))
vi.mock('../../strings', () => ({}))
vi.mock('@/components/ModalFrame', () => ({ ModalFrame: (p: { children?: unknown; footer?: unknown }) => [p.children, p.footer] }))
vi.mock('@/components/CustomDropdown', async () => {
  const { createElement: h } = await import('react')
  return { default: (p: { options: Array<{ value: string; label: string }>; value: string; onChange: (v: string) => void; testId?: string }) =>
    h('button', { 'data-testid': p.testId, onClick: () => p.onChange('1') }, p.options.find((o) => o.value === p.value)?.label) }
})
const answer = vi.hoisted(() => ({ queries: [] as unknown[] }))
vi.mock('@/services/api/client', () => ({ client: { post: async () => ({ data: { window: [0, 60, 60], reads: 2, notes: [], queries: answer.queries } }) } }))

import { createElement } from 'react'

import type { Panel } from '../../model'
import type { Frame } from '../../queries'
import { mount, type Mounted } from '../../renderTest'
import { CompareCard, TrendCard, VersusCard } from './CompareCard'
import { drawnSeries, queryUnits, readWriting } from './units'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const frame = (refId: string, pod: string, v: number): Frame => ({ refId, name: pod, labels: pod ? { pod } : {}, times: [60, 120], values: [v, v] })
const panelOf = (extra: Record<string, unknown>): Panel => ({ kind: 'timeseries', queries: [{ refId: 'A', expr: 'a' }, { refId: 'B', expr: 'b' }], ...extra }) as unknown as Panel

const compare = async (panel: Panel, frames: Frame[], queries: unknown[]) => {
  answer.queries = queries
  mounted = await mount(createElement(CompareCard, { input: { cluster: 'c', dashboardId: 'd', requests: [] }, title: 't', writing: readWriting(panel, frames).ofQuery, onClose: () => {} }))
  for (let i = 0; i < 5; i++) await mounted.settle()
  return mounted.findAll((n) => n.attributes['data-testid'] === 'compare-query').map((n) => n.textContent)
}
const level = (ref: string, v: number) => ({ ref_id: ref, before: v, after: v, delta: 0 })
const versus = async (panel: Panel, frames: Frame[]) => {
  mounted = await mount(createElement(VersusCard, { series: drawnSeries(panel, frames), title: 't', onClose: () => {} }))
  return mounted.find('versus-rows')?.textContent ?? ''
}

describe('how the analysis cards write a series', () => {
  it('takes an override\'s unit: bytes in a percent panel', async () => {
    const panel = panelOf({ fieldDefaults: { unit: 'percent' }, overrides: [{ matcher: { kind: 'byRefId', value: 'B' }, set: { unit: 'bytes' } }] })
    const frames = [frame('A', 'cpu', 40), frame('B', 'mem', 2147483648), frame('B', 'mem2', 1073741824)]
    const [a, b] = await compare(panel, frames, [level('A', 40), level('B', 2147483648)])
    expect(a).toContain('"before":"40%"')
    expect(b).toContain('"before":"2 GiB"')
    await mounted?.unmount()
    const shown = await versus(panel, frames)
    expect(shown).toContain('"level":"2 GiB"')
    expect(shown).toContain('"median":"1 GiB"')
    expect(mounted?.find('versus-other-units')?.textContent).toContain('"count":1')
  })

  it('gives hidden inputs of a formula panel no unit of the panel\'s', async () => {
    const panel = panelOf({
      fieldDefaults: { unit: 'percentunit' },
      queries: [{ refId: 'A', expr: 'e', hide: true }, { refId: 'B', expr: 'c', hide: true }, { refId: 'C', ext: { datasource: { uid: '__expr__' }, type: 'math', expression: '$A / $B' } }],
    })
    const [a] = await compare(panel, [frame('A', 'x', 5), frame('B', 'x', 1000)], [level('A', 5)])
    expect(a).toContain('"before":"5"')
    await mounted?.unmount()
    mounted = await mount(createElement(TrendCard, { trends: { trends: [], outliers: [{ series: 'x', direction: 'high', level: 1000 }] } as never, title: 't', writing: readWriting(panel, [frame('B', 'x', 1000)]).ofSeries, onClose: () => {} }))
    expect(mounted.find('outlier-row')?.textContent).toContain('"level":"1000"')
  })

  it('keeps the panel\'s decimals', async () => {
    const panel = panelOf({ fieldDefaults: { unit: 'percent', decimals: 2 } })
    const shown = await versus(panel, [frame('A', 'w', 99.95), frame('A', 'x', 99.97), frame('A', 'y', 99.98), frame('A', 'z', 99.99)])
    expect(shown).toContain('"level":"99.95%"')
  })

  it.each([
    ['percentunit', 0.0004, '0.0400%'],
    ['percent', 40, '40%'],
    ['ms', 1500, '1.50 s'],
    ['s', 90, '1.50 min'],
    [undefined, 7, '7'],
  ])('unit %s', async (unit, v, text) => {
    const [a] = await compare(panelOf({ fieldDefaults: unit ? { unit } : {} }), [frame('A', 'p', v as number)], [level('A', v as number)])
    expect(a).toContain(`"before":"${text}"`)
  })

  it('tells apart series with no labels, as a merge leaves them', async () => {
    mounted = await mount(createElement(VersusCard, { series: drawnSeries(panelOf({}), [frame('A', '', 100), { ...frame('A', '', 2), name: '' }, frame('A', '', 1)].map((f, i) => ({ ...f, name: ['web', 'api', 'db'][i] }))), title: 't', onClose: () => {} }))
    expect(mounted.find('versus-pick')?.textContent).toBe('web')
    await mounted.click(mounted.find('versus-pick'))
    expect(mounted.find('versus-pick')?.textContent).toBe('api')
    expect(mounted.find('versus-rows')?.textContent).toContain('"series":"api"')
  })

  it('tells apart two series of one name and no labels', async () => {
    mounted = await mount(createElement(VersusCard, { series: drawnSeries(panelOf({}), [frame('A', '', 100), frame('A', '', 2), frame('A', '', 1)]), title: 't', onClose: () => {} }))
    await mounted.click(mounted.find('versus-pick'))
    expect(mounted.find('versus-rows')?.textContent).toContain('"level":"2"')
  })

  it('writes a slope and a difference without the panel\'s decimals', async () => {
    const panel = panelOf({ fieldDefaults: { unit: 'percent', decimals: 0 } })
    const [a] = await compare(panel, [frame('A', 'p', 111)], [{ ref_id: 'A', before: 111, after: 111.4, delta: 0.4 }])
    expect(a).toContain('"delta":"0.400%"')
    await mounted?.unmount()
    mounted = await mount(createElement(TrendCard, { trends: { trends: [{ series: 'p', slopePerSec: 0.4 / 3600, fit: 1, crossesAt: null }], outliers: [] } as never, title: 't', writing: readWriting(panel, [frame('A', 'p', 71)]).ofSeries, onClose: () => {} }))
    expect(mounted.find('trend-row')?.textContent).toContain('"slope":"0.400%"')
  })

  it('gives a shown query beside a formula the panel\'s unit', () => {
    const panel = panelOf({ fieldDefaults: { unit: 'bytes' }, queries: [{ refId: 'A', expr: 'a' }, { refId: 'C', ext: { datasource: { uid: '__expr__' }, type: 'math', expression: '$A * 2' } }] })
    expect(readWriting(panel, [frame('A', 'p', 1)]).ofQuery('A')).toEqual({ unit: 'bytes' })
  })

  it('says another unit, not a lone series, and opens on a series that has a peer', async () => {
    const bytes = { matcher: { kind: 'byRefId', value: 'B' }, set: { unit: 'bytes' } }
    const panel = panelOf({ fieldDefaults: { unit: 'percent' }, overrides: [bytes] })
    mounted = await mount(createElement(VersusCard, { series: drawnSeries(panel, [frame('A', 'cpu', 40), frame('B', 'mem', 2 ** 31)]), title: 't', onClose: () => {} }))
    expect(mounted.find('versus-none')?.textContent).toBe('dashboards.analysis.versusNoPeer')
    await mounted.unmount()
    mounted = await mount(createElement(VersusCard, { series: drawnSeries(panel, [frame('A', 'x', 1), frame('A', 'y', 2), frame('B', 'mem', 2 ** 31)]), title: 't', onClose: () => {} }))
    expect(mounted.find('versus-rows')).toBeTruthy()
  })

  it('tells the unit of each query, and none where an override picks series by name', () => {
    const byRef = { matcher: { kind: 'byRefId', value: 'B' }, set: { unit: 'bytes' } }
    expect(queryUnits(panelOf({ fieldDefaults: { unit: 'percent' }, overrides: [byRef] }), ['A', 'B'])).toEqual(['percent', 'bytes'])
    const byName = { matcher: { kind: 'byName', value: 'mem' }, set: { unit: 'bytes' } }
    expect(queryUnits(panelOf({ fieldDefaults: { unit: 'percent' }, overrides: [byName] }), ['A'])).toEqual([''])
  })

  it('gives no unit where an override picking series by name or value clears it', () => {
    for (const matcher of [{ kind: 'byName', value: 'mem' }, { kind: 'byValue', options: { reducer: 'allIsZero' } }]) {
      const panel = panelOf({ fieldDefaults: { unit: 'percent' }, overrides: [{ matcher, set: { unit: '' } }] })
      expect(queryUnits(panel, ['A'])).toEqual([''])
    }
  })

  it('reads no query\'s name as a series name, and gives no unit at all with a transformation on', () => {
    const pattern = { matcher: { kind: 'byRegexp', value: '/B|mem/' }, set: { unit: 'bytes' } }
    const panel = panelOf({ fieldDefaults: { unit: 'percent' }, overrides: [pattern] })
    expect(queryUnits(panel, ['A', 'B'])).toEqual(['', ''])
    expect(readWriting(panel, []).ofQuery('B')).toEqual({ unit: 'percent' })
    const byRef = { matcher: { kind: 'byRefId', value: 'A' }, set: { unit: 'decgbytes' } }
    const transformed = panelOf({ overrides: [byRef], transforms: [{ id: 'calculateField' }] })
    expect(queryUnits(transformed, ['A'])).toEqual([''])
    expect(readWriting(transformed, [frame('A', 'p', 1)]).ofQuery('A')).toEqual({})
  })
})
