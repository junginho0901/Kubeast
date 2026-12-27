import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const confirm = vi.hoisted(() => vi.fn())
const refresh = vi.hoisted(() => vi.fn())

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => confirm }))
vi.mock('../useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('../PanelFrame', () => ({ default: 'PanelFrame' }))
// the AI help has its own tests (ai/assist.test.ts, ai/useAssist.test.ts); here it is off
const assistHeld = vi.hoisted(() => ({ value: [] as { key: string; before: string; after: string }[] }))
const assistInput = vi.hoisted(() => ({ value: null as null | { written?: Panel; resolveQueries?: (q: Query[]) => Query[]; drawn?: unknown; empty?: boolean } }))
const previewCtx = vi.hoisted(() => ({ value: null as unknown }))
vi.mock('../ai/useAssist', () => ({ useAssist: (i: { resolveQueries?: (q: Query[]) => Query[] }) => (assistInput.value = i, { available: false, changes: false, busy: false, held: assistHeld.value, asks: [], answers: {}, say: '', explanation: '', failure: '', tries: 0, dropped: 0 }) }))
vi.mock('./panel/usePreview', () => ({ usePreview: () => ({ ctx: previewCtx.value, cluster: 'c1', refresh }) }))
vi.mock('./panel/usePreviewReads', () => ({ usePreviewReads: () => ({ status: {}, reading: false, stop: () => undefined }) }))
vi.mock('./panel/useSources', async (importOriginal) => ({ ...(await importOriginal<typeof import('./panel/useSources')>()), useBuilderSources: () => ({ source: {}, completion: {} }) }))

import type { Panel, Query } from '../model'
import { Dialog } from '@/components/ui/Dialog'
import PanelEditor from './PanelEditor'
import OptionsPane from './panel/OptionsPane'
import QueryCards from './panel/QueryCards'
import { EDITOR_BUILDER_READS, EDITOR_PREVIEW_AUTO_READS } from './panel/useSources'

// The panel editor as a person uses it, without a browser: typing sends nothing, leaving a card reads the preview a few
// times and then leaves it to Run, Apply writes the blank title and unit of a new panel, and a closed editor with
// changes asks first.

type El = { type: unknown; props: Record<string, unknown> }
const call = (el: El, handler: string, ...args: unknown[]) => (el.props[handler] as (...a: unknown[]) => unknown)(...args)
const settle = () => new Promise((r) => setTimeout(r, 5))

const context = { variables: [], time: { from: 'now-1h', to: 'now' }, scopeCluster: 'c1', title: 'D' }
const fresh: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: '' }] }
const saved: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'node_memory_MemAvailable_bytes' }] }
const onApply = vi.fn()
const onClose = vi.fn()
const place = { section: '', x: '0', y: '0', w: '12', h: '8' }

const draw = (panel: Panel, panelKey: string | null) => fakeRender(() => PanelEditor({ panelKey, panel, place: place as never, sections: [], context, onApply, onClose }))
const cards = (panel: Panel, key: string | null) => elementsOf(draw(panel, key), (_p, type) => type === QueryCards)[0] as El
const queriesOf = (expr: string): Query[] => [{ refId: 'A', store: 'prometheus', expr }]

beforeEach(() => {
  for (const f of [confirm, refresh, onApply, onClose]) f.mockReset()
  previewCtx.value = null
  assistInput.value = null
})
afterEach(() => fakeUnmount())

describe('reading the preview', () => {
  it('sends nothing while queries are typed or picked; leaving the card reads them, Run and Ctrl+Enter always do', () => {
    expect(cards(fresh, null).props.stale).toBe(false)
    call(cards(fresh, null), 'onChange', queriesOf('up'))
    expect(cards(fresh, null).props.stale).toBe(true)
    expect(refresh).not.toHaveBeenCalled()
    call(cards(fresh, null), 'onLeave')
    expect(cards(fresh, null).props.stale).toBe(false)
    call(cards(fresh, null), 'onChange', queriesOf('up{a="b"}'))
    call(cards(fresh, null), 'onRun')
    expect(cards(fresh, null).props.stale).toBe(false)
    call(cards(fresh, null), 'onChange', queriesOf('up{a="c"}'))
    call(cards(fresh, null), 'onRefresh')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(cards(fresh, null).props.stale).toBe(false)
  })

  it('reads for a left card only so many times; after that the person asks with Run', () => {
    for (let i = 0; i < EDITOR_PREVIEW_AUTO_READS; i++) {
      call(cards(fresh, null), 'onChange', queriesOf(`m${i}`))
      call(cards(fresh, null), 'onLeave')
      expect(cards(fresh, null).props.stale).toBe(false)
    }
    call(cards(fresh, null), 'onChange', queriesOf('another'))
    call(cards(fresh, null), 'onLeave')
    expect(cards(fresh, null).props.stale).toBe(true)
    call(cards(fresh, null), 'onRun')
    expect(cards(fresh, null).props.stale).toBe(false)
  })

  it('leaves the reads of the builder and of the preview room for the variables within 20', () => {
    expect(EDITOR_BUILDER_READS + EDITOR_PREVIEW_AUTO_READS).toBeLessThanOrEqual(18)
  })
})

describe('a text panel', () => {
  it('gives the queries back when the panel turns to a kind that reads again', () => {
    const options = () => elementsOf(draw(saved, 'a'), (_p, type) => type === OptionsPane)[0] as El
    call(options(), 'update', { kind: 'text' })
    expect(elementsOf(draw(saved, 'a'), (_p, type) => type === QueryCards)).toHaveLength(0)
    call(options(), 'update', { kind: 'stat' })
    expect(cards(saved, 'a').props.queries).toEqual(saved.queries)
  })
})

describe('Apply', () => {
  const apply = (panel: Panel, key: string | null) => {
    const [button] = elementsOf(draw(panel, key), (p) => p['data-testid'] === 'panel-editor-apply') as El[]
    call(button, 'onClick')
  }

  it("gives a new panel the title and the unit its blank fields stand for", () => {
    call(cards(fresh, null), 'onChange', queriesOf('node_memory_MemAvailable_bytes'))
    apply(fresh, null)
    const out = onApply.mock.calls[0][0] as Panel
    expect(out.title).toBe('Node memory MemAvailable bytes')
    expect(out.fieldDefaults?.unit).toBe('bytes')
  })

  it("leaves a saved panel's blank title blank", () => {
    apply(saved, 'a')
    // nothing changed: the panel itself comes back
    expect((onApply.mock.calls[0][0] as Panel).title).toBeUndefined()
  })

  it('carries what the AI help changed, and the fields the person changed themselves, to the dashboard for its Save dialog', () => {
    assistHeld.value = [{ key: 'unit', before: '', after: 'bytes' }]
    call(cards(fresh, null), 'onChange', queriesOf('up'))
    apply(fresh, null)
    expect(onApply.mock.calls[0][2]).toEqual({ changes: assistHeld.value, touched: ['query:A'] })
    assistHeld.value = []
  })

  it('hands the AI help the queries as the preview sends them, the variable and $__rate_interval written in (K6)', () => {
    const to = Date.UTC(2026, 11, 3, 6, 0, 0)
    previewCtx.value = {
      cluster: 'c1', fromMs: to - 3_600_000, toMs: to, utcOffsetSec: 0,
      scope: { variables: [{ name: 'namespace', kind: 'query', value: ['web'], text: ['web'], options: ['web'] }], fromMs: to - 3_600_000, toMs: to },
    }
    draw(saved, 'p1')
    const resolve = assistInput.value?.resolveQueries
    expect(resolve).toBeTypeOf('function')
    const [q] = resolve!(queriesOf('sum(rate(http_requests_total{namespace="$namespace"}[$__rate_interval]))'))
    expect(q.expr).toBe('sum(rate(http_requests_total{namespace="web"}[1m0s]))')
  })

  it('hands the AI help the panel as drawn, which says what unit each query is read in', () => {
    draw(saved, 'p1')
    expect(assistInput.value?.written).toMatchObject({ kind: saved.kind, queries: saved.queries })
  })

  it("does not write a unit the query's scale makes wrong", () => {
    call(cards(fresh, null), 'onChange', queriesOf('container_memory_working_set_bytes / 1024 / 1024'))
    apply(fresh, null)
    expect((onApply.mock.calls[0][0] as Panel).fieldDefaults?.unit).toBeUndefined()
  })
})

describe('closing', () => {
  const overlay = (panel: Panel, key: string | null) => elementsOf(draw(panel, key), (_p, type) => type === Dialog)[0] as El

  it('asks before it drops changes, and stays open on No', async () => {
    call(cards(fresh, null), 'onChange', queriesOf('up'))
    confirm.mockResolvedValue(false)
    call(overlay(fresh, null), 'onClose')
    await settle()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes on Yes, and closes without asking when nothing changed', async () => {
    call(cards(fresh, null), 'onChange', queriesOf('up'))
    confirm.mockResolvedValue(true)
    call(overlay(fresh, null), 'onClose')
    await settle()
    expect(onClose).toHaveBeenCalledTimes(1)
    fakeUnmount()
    onClose.mockReset()
    confirm.mockReset()
    call(overlay(fresh, null), 'onClose')
    await settle()
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('what the AI help is told the preview drew', () => {
  it('is what the preview says of itself, and nothing once its queries are not the ones in the form', () => {
    previewCtx.value = { cluster: 'c1', fromMs: 0, toMs: 3_600_000, utcOffsetSec: 0, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } }
    const frame = () => elementsOf(draw(saved, 'a'), (_p, type) => type === 'PanelFrame')[0] as El
    const tell = (shown: object) => { call(frame(), 'tell', 'a', { title: '', kind: 'traces', ...shown }); draw(saved, 'a') }
    tell({ state: 'shown', spans: 12 })
    expect(assistInput.value?.drawn).toEqual({ spans: 12 })
    // a refresh that failed leaves the drawing before it on screen
    tell({ state: 'refresh_failed' })
    expect(assistInput.value?.drawn).toBeUndefined()
    tell({ state: 'no_data' })
    expect(assistInput.value).toMatchObject({ empty: true, drawn: undefined })
    tell({ state: 'shown', series: 2 })
    call(cards(saved, 'a'), 'onChange', queriesOf('up'))
    draw(saved, 'a')
    expect(assistInput.value?.drawn).toBeUndefined()
    tell({ state: 'no_data' })
    expect(assistInput.value?.empty).toBe(false)
  })
})
