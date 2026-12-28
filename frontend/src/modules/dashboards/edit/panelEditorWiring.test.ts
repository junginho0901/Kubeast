import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const previewCtx = vi.hoisted(() => ({ value: null as unknown }))
const assisted = vi.hoisted(() => ({ input: null as { drawnValues?: unknown } | null }))
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => vi.fn() }))
vi.mock('../useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('../PanelFrame', () => ({ default: 'PanelFrame' }))
vi.mock('../ai/useAssist', () => ({ useAssist: (i: { drawnValues?: unknown }) => (assisted.input = i, { available: false, changes: false, busy: false, held: [], asks: [], answers: {}, say: '', explanation: '', failure: '', tries: 0, dropped: 0 }) }))
vi.mock('./panel/usePreview', () => ({ usePreview: () => ({ ctx: previewCtx.value, cluster: 'c1', refresh: vi.fn() }) }))
vi.mock('./panel/usePreviewReads', () => ({ usePreviewReads: () => ({ status: {}, reading: false, stop: () => undefined }) }))
vi.mock('./panel/useSources', async (importOriginal) => ({ ...(await importOriginal<typeof import('./panel/useSources')>()), useBuilderSources: () => ({ source: {}, completion: {} }) }))

import type { Panel } from '../model'
import PanelEditor from './PanelEditor'
import OptionsPane from './panel/OptionsPane'
import QueryCards from './panel/QueryCards'

// What the editor connects: the panel's own time to the query cards, the Auto reads to the range the panel reads, the
// series names to the options.

type El = { type: unknown; props: Record<string, unknown> }
const DAY = 86_400_000
const context = { variables: [], time: { from: 'now-7d', to: 'now' }, scopeCluster: 'c1', title: 'D' }
const place = { section: '', x: '0', y: '0', w: '12', h: '8' }
const base: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }
const draw = (panel: Panel) => fakeRender(() => PanelEditor({ panelKey: 'k', panel, place: place as never, sections: [], context, onApply: vi.fn(), onClose: vi.fn() }))
const cards = (panel: Panel) => elementsOf(draw(panel), (_p, type) => type === QueryCards)[0] as El

beforeEach(() => { previewCtx.value = { fromMs: 100 * DAY, toMs: 107 * DAY } })
afterEach(() => fakeUnmount())

describe('the panel editor', () => {
  it('gives the query cards the panel time and takes a change into the form', () => {
    const c = cards({ ...base, ext: { timeFrom: '1h', timeShift: '1d' } })
    expect(c.props.time).toEqual({ from: '1h', shift: '1d' })
    ;(c.props.onTime as (x: unknown) => void)({ timeFrom: '2h' })
    expect((cards({ ...base, ext: { timeFrom: '1h', timeShift: '1d' } }).props.time as { from: string }).from).toBe('2h')
  })

  it('works the Auto reads out for the range the panel reads, not the dashboard\'s', () => {
    const own = (cards({ ...base, ext: { timeFrom: '1h', maxDataPoints: 900 } }).props.reads as { interval: string })
    fakeUnmount()
    const dash = (cards({ ...base, ext: { maxDataPoints: 900 } }).props.reads as { interval: string })
    expect([dash.interval, own.interval]).toEqual(['10m', '15s'])
  })

  it('hands the AI help the lowest and highest value the preview drew', () => {
    const frame = elementsOf(draw(base), (_p, type) => type === 'PanelFrame')[0] as El
    ;(frame.props.onRead as (r: unknown) => void)({ moreSeries: 0, logs: [], logsTruncated: false, frames: [{ refId: 'A', name: 'a', labels: {}, times: [1, 2], values: [0.25, null] }, { refId: 'A', name: 'b', labels: {}, times: [1], values: [0.9] }] })
    draw(base)
    expect(assisted.input?.drawnValues).toEqual({ min: 0.25, max: 0.9 })
  })

  it('hands the options the names the series are drawn under', () => {
    const o = elementsOf(draw(base), (_p, type) => type === OptionsPane)[0] as El
    expect(Array.isArray(o.props.displayNames)).toBe(true)
  })
})
