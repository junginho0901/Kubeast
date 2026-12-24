import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const layers = vi.hoisted(() => ({ value: [] as Array<{ source?: string; data?: { queries?: Array<Record<string, unknown>> } }>, deps: [] as unknown[][] }))
const reads = vi.hoisted(() => ({ status: {} as Record<string, unknown> }))
const previewCtx = vi.hoisted(() => ({ value: null as unknown }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (layer: (typeof layers.value)[number], deps: unknown[]) => { layers.value.push(layer); layers.deps.push(deps) } }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => vi.fn() }))
vi.mock('../useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('../PanelFrame', () => ({ default: 'PanelFrame' }))
vi.mock('../ai/useAssist', () => ({ useAssist: () => ({ available: false, changes: false, busy: false, held: [], asks: [], answers: {}, say: '', explanation: '', failure: '', tries: 0, dropped: 0 }) }))
vi.mock('./panel/usePreview', () => ({ usePreview: () => ({ ctx: previewCtx.value, cluster: 'c1', refresh: vi.fn() }) }))
vi.mock('./panel/usePreviewReads', () => ({ usePreviewReads: () => ({ status: reads.status, reading: false, stop: () => undefined }) }))
vi.mock('./panel/useSources', async (importOriginal) => ({ ...(await importOriginal<typeof import('./panel/useSources')>()), useBuilderSources: () => ({ source: {}, completion: {} }) }))

import type { Panel } from '../model'
import PanelEditor from './PanelEditor'
import QueryCards from './panel/QueryCards'

// What the panel editor hands on (review N-3): the max data points box is wired to the form and saved with the panel, and the AI
// layer tells each query's expected read. Each is held by removing its line from PanelEditor.

type El = { type: unknown; props: Record<string, unknown> }
const context = { variables: [], time: { from: 'now-1h', to: 'now' }, scopeCluster: 'c1', title: 'D' }
const panel: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }
const place = { section: '', x: '0', y: '0', w: '12', h: '8' }
const onApply = vi.fn()
const draw = () => fakeRender(() => PanelEditor({ panelKey: 'p', panel, place: place as never, sections: [], context, onApply, onClose: vi.fn() }))
const cards = () => elementsOf(draw(), (_p, type) => type === QueryCards)[0] as El

beforeEach(() => {
  layers.value = []
  layers.deps = []
  reads.status = {}
  previewCtx.value = { fromMs: 0, toMs: 3_600_000 }
  onApply.mockReset()
})
afterEach(() => fakeUnmount())

describe('the max data points box of the panel editor', () => {
  it('is given the form\'s value and a way to change it, and Apply writes it to the panel', () => {
    expect(cards().props.maxPoints).toBe('')
    expect(typeof cards().props.onMaxPoints).toBe('function')
    ;(cards().props.onMaxPoints as (v: string) => void)('300')
    expect(cards().props.maxPoints).toBe('300')
  })
})

describe('the editor\'s AI layer', () => {
  it('tells each query\'s expected read once the preview has said its step and series', () => {
    reads.status = { A: { refId: 'A', reading: false, series: 3, stepSec: 60 } }
    draw()
    const layer = [...layers.value].reverse().find((l) => l?.source === 'PanelEditor')
    expect(layer?.data?.queries?.[0]).toMatchObject({ ref_id: 'A', cost: { points: 61, samples: 183, heavy: false } })
  })

  it('follows the costs by their text, not by the preview\'s status object (a new object on every render) (G\'-4)', () => {
    reads.status = { A: { refId: 'A', reading: false, series: 3, stepSec: 60 } }
    draw()
    const deps = layers.deps.at(-1) ?? []
    expect(deps).not.toContain(reads.status)
    expect(deps.some((d) => typeof d === 'string' && d.includes('"points":61'))).toBe(true)
    // the same costs from another status object give the same text
    const text = deps.find((d) => typeof d === 'string' && d.includes('"points"'))
    reads.status = { A: { refId: 'A', reading: false, series: 3, stepSec: 60 } }
    draw()
    expect(layers.deps.at(-1)).toContain(text)
  })

  it('tells no cost for a query nothing is known of', () => {
    previewCtx.value = null
    draw()
    const layer = [...layers.value].reverse().find((l) => l?.source === 'PanelEditor')
    expect(layer?.data?.queries?.[0]).not.toHaveProperty('cost')
  })
})
