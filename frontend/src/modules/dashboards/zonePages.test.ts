import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// What a page's zone does to what is already drawn: a panel's body is drawn again when it changes, a page that leaves
// takes it along, a graph's text follows the panel's own zone, and the settings' range field turns what is typed into
// a moment of the dashboard's zone.

await vi.hoisted(async () => (await import('./panels/fakeDom')).installFakeDom())

vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener() {}, removeEventListener() {} }
    scales = {}
    cursor = { idx: 0, top: 10, left: 10 }
    setData() {}
    setScale() {}
    setSeries() {}
    setCursor() {}
    setSelect() {}
    setSize() {}
    redraw() {}
    destroy() {}
    posToVal() { return 1 }
    valToPos() { return 0 }
    bbox = { left: 0, top: 0, width: 400, height: 200 }
  }
  return { default: FakeUPlot }
})
vi.mock('uplot/dist/uPlot.min.css', () => ({}))

vi.mock('./panels/bodies', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./panels/bodies')>()
  const { createElement: el, useState } = await import('react')
  const { formatTime } = await import('./zoneTime')
  // a body that keeps the text it wrote when it was mounted, as a memo of a panel does
  const Probe = () => el('p', null, `kept=${useState(() => formatTime(Date.parse('2026-12-01T01:00:00Z')))[0]}`)
  return { ...actual, PANEL_BODIES: { ...actual.PANEL_BODIES, table: Probe } }
})

vi.mock('./alerts/enrich/useEnrich', () => ({ useEnrichReads: () => ({}) }))
vi.mock('./alerts/enrich/EnrichView', async () => {
  const { createElement: el } = await import('react')
  const { formatTime } = await import('./zoneTime')
  return { default: () => el('p', null, `alert=${formatTime(Date.parse('2026-12-01T01:00:00Z'))}`) }
})

vi.mock('./screenHooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./screenHooks')>()
  return { ...actual, useNearScreen: () => [{ current: null }, true], useFarScreen: () => false, useWidth: () => [{ current: null }, 600], usePageVisible: () => true, useForcedColors: () => false, resolveColor: (c: string) => c }
})

vi.mock('./usePanelResult', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./usePanelResult')>()
  const data = { frames: [{ refId: 'A', name: 'a', labels: {}, times: [1], values: [1] }], moreSeries: 0 }
  return {
    ...actual,
    usePanelResult: (requests: unknown[], _enabled: boolean, view?: string) =>
      actual.panelReadOf(null, requests.map(() => ({ skipped: false, pending: false, failed: false, data, dataUpdatedAt: 1, errorUpdatedAt: 0 })), view).read,
  }
})

import { act, createElement, useState, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx, type PageContextValue } from '@/components/PageContext'
import { addDashboardsStrings } from './strings'
import PanelFrame, { type PanelFrameProps } from './PanelFrame'
import TimeseriesPanel from './panels/TimeseriesPanel'
import AlertEnrichPanel from './alerts/enrich/AlertEnrichPanel'
import { byTestId, FakeNode, propsOf, walk } from './panels/fakeDom'
import SettingsEditor from './edit/SettingsEditor'
import { applySettings, blankDashboard, settingsForm, settingsProblems, type SettingsForm } from './edit/draft'
import { keptRange, shownZone, useShownZone } from './zoneTime'
import type { Panel } from './model'

const i18n = i18next.createInstance()
const before = process.env.TZ
beforeAll(async () => {
  process.env.TZ = 'Asia/Seoul'
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
afterAll(() => { process.env.TZ = before })

let root: Root | null = null
let container: FakeNode
afterEach(async () => { await act(async () => { root?.unmount() }); root = null })

const page: PageContextValue = {
  pageType: 'other', pageTitle: '', path: '/',
  registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/', snapshotAt: '', contextChanged: false, overlays: [] }),
}
const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
const wrap = (el: ReactElement) => createElement(MemoryRouter, null,
  createElement(QueryClientProvider, { client },
    createElement(I18nextProvider, { i18n },
      createElement(ClusterContext.Provider, { value: { currentCluster: 'c1', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
        createElement(PageContextCtx.Provider, { value: page }, el)))))

async function draw(el: ReactElement) {
  if (!root) {
    container = new FakeNode(1, 'div', document as unknown as FakeNode)
    root = createRoot(container as unknown as Element)
  }
  await act(async () => { root!.render(wrap(el)) })
}
const text = (n: FakeNode = container): string => (n.nodeType === 3 ? String((n as unknown as { nodeValue: string }).nodeValue) : n.childNodes.length ? n.childNodes.map(text).join('') : n.textContent ?? '')

const fromMs = Date.parse('2026-12-01T00:00:00Z')
const panel: Panel = { kind: 'table', title: 'Pods', queries: [{ refId: 'A', expr: 'up' }] }
const ctx: PanelFrameProps['ctx'] = { cluster: 'c1', screen: 'explore', fromMs, toMs: fromMs + 3_600_000, scope: { variables: [], fromMs, toMs: fromMs + 3_600_000 }, utcOffsetSec: 0 }
const frame = () => createElement(PanelFrame, { name: 'p', panel, title: 'Pods', ctx })

function Publishes({ zone, children }: { zone: string; children?: ReactElement }) {
  useShownZone(zone)
  return children ?? null
}

describe('the zone a page published', () => {
  it('draws a panel body again when it changes', async () => {
    await draw(createElement(Publishes, { zone: 'utc', children: frame() }))
    expect(text()).toContain('kept=2026-12-01 01:00:00')
    await draw(createElement(Publishes, { zone: 'Asia/Tokyo', children: frame() }))
    expect(text()).toContain('kept=2026-12-01 10:00:00')
  })

  it('leaves with the page', async () => {
    await draw(createElement(Publishes, { zone: 'utc' }))
    expect(shownZone()).toBe('utc')
    await draw(createElement('p'))
    expect(shownZone()).toBe('')
  })

  it('is not kept by a screen that takes the page’s place and publishes none', async () => {
    await draw(createElement('div', { key: 'a' }, createElement(Publishes, { zone: 'utc' })))
    await draw(createElement('section', { key: 'b' }, frame()))
    expect(text()).toContain('kept=2026-12-01 10:00:00')
  })

  it('is not kept by the alert window’s context either', async () => {
    await draw(createElement('div', { key: 'a' }, createElement(Publishes, { zone: 'utc' })))
    await draw(createElement('section', { key: 'b' }, createElement(AlertEnrichPanel, { alert: { alertname: 'KubePodCrashLooping', labels: { namespace: 'a', pod: 'b' }, cluster: 'c1' } } as never)))
    expect(text()).toContain('alert=2026-12-01 10:00:00')
  })
})

describe('a graph in a zone of its own', () => {
  it('writes the time under the keys in that zone', async () => {
    const times = [fromMs / 1000, fromMs / 1000 + 60]
    const result = { frames: [{ refId: 'A', name: 'a', labels: {}, times, values: [1, 2] }], moreSeries: 0 }
    await draw(createElement(TimeseriesPanel, { panel: { kind: 'timeseries', title: 'T', queries: [] }, title: 'T', result, fromMs, toMs: fromMs + 3_600_000, timezone: 'utc' } as never))
    const keyed = walk(container).filter((n) => typeof propsOf(n).onKeyDown === 'function')
    await act(async () => {
      for (const n of keyed) (propsOf(n)!.onKeyDown as (e: unknown) => void)({ key: 'End', preventDefault() {}, stopPropagation() {}, currentTarget: n, target: n })
    })
    expect(text()).toContain('2026-12-01 00:01:00')
  })
})

describe('the settings’ default range', () => {
  const base = settingsForm({ ...blankDashboard('c1'), metadata: { name: 'web', title: 'Web', scope: { cluster: 'c1' } } }, 'shared')
  let held: SettingsForm
  function Settings({ initial }: { initial: SettingsForm }) {
    const [form, setForm] = useState(initial)
    held = form
    return createElement(SettingsEditor, { form, problems: settingsProblems(form), onChange: (c) => setForm((f) => ({ ...f, ...c })), isNew: false, ownsIt: true, clusters: [] })
  }
  const inputs = () => walk(container).filter((n) => n.nodeName === 'INPUT' && String(propsOf(n).className ?? '').includes('font-mono') && typeof propsOf(n).onBlur === 'function')
  const typeAndLeave = async (value: string) => {
    await act(async () => { (propsOf(inputs()[0]!)!.onChange as (e: unknown) => void)({ target: { value } }) })
    await act(async () => { (propsOf(inputs()[0]!)!.onBlur as () => void)() })
  }

  it('makes what is typed a moment of the dashboard zone when the field is left', async () => {
    await draw(createElement(Settings, { initial: { ...base, timezone: 'utc', timeFrom: '2026-11-30 00:00', timeTo: 'now' } }))
    await typeAndLeave('2026-12-01 10:00')
    expect(held.timeFrom).toBe('2026-12-01T10:00:00Z')
    expect(applySettings(blankDashboard('c1'), held).spec.time.from).toBe('2026-12-01T10:00:00Z')
  })

  it('keeps a time the zone skips as typed, says why beside the field and holds the save', async () => {
    await draw(createElement(Settings, { initial: { ...base, timezone: 'Europe/Berlin', timeFrom: '2026-03-01 00:00', timeTo: 'now' } }))
    await typeAndLeave('2026-03-29 02:30')
    expect(held.timeFrom).toBe('2026-03-29 02:30')
    expect(propsOf(inputs()[0]!)!.value).toBe('2026-03-29 02:30')
    expect(propsOf(inputs()[0]!)!['aria-invalid']).toBe(true)
    expect(text(byTestId(container, 'field-problem')!)).toContain('Europe/Berlin')
    expect(settingsProblems(held).map((p) => p.code)).toContain('skipped')
  })

  it('reads a time held back in the new zone when the zone is changed', async () => {
    await draw(createElement(Settings, { initial: { ...base, timezone: 'Europe/Berlin', timeFrom: '2026-03-01 00:00', timeTo: 'now' } }))
    await typeAndLeave('2026-03-29 02:30')
    await act(async () => { (propsOf(byTestId(container, 'settings-timezone')!)!.onClick as (e: unknown) => void)({ preventDefault() {}, stopPropagation() {} }) })
    const utc = walk(container).find((n) => n.attributes.role === 'option' && text(n) === 'UTC')
    await act(async () => { (propsOf(utc!)!.onClick as (e: unknown) => void)({ preventDefault() {}, stopPropagation() {} }) })
    expect(held.timezone).toBe('utc')
    expect(held.timeFrom).toBe('2026-03-29T02:30:00Z')
    expect(settingsProblems(held)).toEqual([])
  })

  it('does not judge the range the dashboard already holds', () => {
    const form = { ...base, timezone: 'Europe/Berlin', timeFrom: '2026-03-29 02:30', timeTo: 'now' }
    expect(settingsProblems(form, { from: '2026-03-29 02:30', to: 'now' }).map((p) => p.code)).not.toContain('skipped')
  })

  it('shows a value put back after typing on the zone clock again', async () => {
    const initial = { ...base, timezone: 'utc', timeFrom: '2026-12-01 10:00', timeTo: 'now' }
    let undo: () => void = () => {}
    function Undoable() {
      const [from, setFrom] = useState(initial.timeFrom)
      undo = () => setFrom(initial.timeFrom)
      return createElement(SettingsEditor, { form: { ...initial, timeFrom: from }, problems: [], onChange: (c) => { if (c.timeFrom !== undefined) setFrom(c.timeFrom) }, isNew: false, ownsIt: true, clusters: [] })
    }
    await draw(createElement(Undoable))
    await act(async () => { (propsOf(inputs()[0]!)!.onChange as (e: unknown) => void)({ target: { value: '2026-12-02 11:00' } }) })
    await act(async () => { undo() })
    expect(propsOf(inputs()[0]!)!.value).toBe('2026-12-01 01:00:00')
  })

  it('keeps in the tab’s draft the moment of what is being typed, and no other text', () => {
    expect(keptRange({ from: '2026-12-01 10:00', to: '2026-12-02 10:00' }, new Set(['2026-12-01 10:00']), 'utc')).toEqual({ from: '2026-12-01T10:00:00Z', to: '2026-12-02 10:00' })
  })
})
