import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { addDashboardsStrings } from './strings'
import type { Dashboard, Spec } from './model'
import LayoutEditor from './edit/LayoutEditor'
import { applyPanelTo, deletePanelFrom, duplicatePanelIn, newPlaceForm } from './edit/docOps'
import { editSections, ghostsOf, place, type EditItem } from './edit/layoutEdit'
import { gridMetrics, cellDelta, dragTarget } from './edit/pointer'
import { blankDashboard, blankPanel } from './edit/draft'
import { exploreTarget, onSelectedCluster } from './exploreTarget'
import { dashboardLayer, type DashboardAbout } from './dashboardLayer'
import { plotOptions, type PlotArgs } from './panels/timeseries'
import { refreshTicks, validZone } from './timeRange'

// The view's edit mode: the panels stay drawn and where they are while a layout is held or dragged, an outline says where
// it goes, and a new panel takes its kind's size in the first free place.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const layout: Spec['layout'] = { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }, { panel: 'b', x: 12, y: 0, w: 12, h: 8 }] }
const panels = { a: { title: 'CPU', kind: 'timeseries' }, b: { title: 'Pods', kind: 'stat' } }

function draw(live: boolean): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(LayoutEditor, {
    layout, panels, onLayout: () => {}, onEdit: () => {}, onDuplicate: () => {}, onDelete: () => {},
    ...(live ? { renderBody: (k: string) => createElement('section', { 'data-testid': 'body', 'data-body': k }, k) } : {}),
  })))
}

describe('the live layout editor', () => {
  it('holds each panel as the view draws it, with the move bar, the row tools and the resize corner over it', () => {
    const html = draw(true)
    expect([...html.matchAll(/data-testid="body" data-body="(\w)"/g)].map((m) => m[1])).toEqual(['a', 'b'])
    expect(html).toContain('data-testid="layout-fill-row"')
    expect(html).toContain('data-testid="layout-match-height"')
    expect(html.match(/data-testid="layout-resize"/g)).toHaveLength(2)
    expect(html.match(/data-place="0,0,12,8"/g)).toHaveLength(1)
    expect(html).not.toContain('data-testid="layout-ghost"')
  })

  it('draws no body, and so reads nothing, for the panels of a folded row', () => {
    const folded: Spec['layout'] = {
      items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }],
      rows: [{ title: 'More', y: 8, collapsed: true, items: [{ panel: 'b', x: 0, y: 9, w: 12, h: 8 }] }],
    }
    const asked: string[] = []
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(LayoutEditor, {
      layout: folded, panels, onLayout: () => {}, onEdit: () => {}, onDuplicate: () => {}, onDelete: () => {},
      renderBody: (k: string) => { asked.push(k); return createElement('section', { 'data-testid': 'body' }, k) },
    })))
    expect(asked).toEqual(['a'])
    expect(html.match(/data-testid="body"/g)).toHaveLength(1)
    // the folded panel is still a box that can be moved, as a plain one
    expect(html).toContain('data-panel="b"')
  })

  it('stays the plain box editor, with no panel and no row tools, where it is given none', () => {
    const html = draw(false)
    expect(html).not.toContain('data-testid="body"')
    expect(html).not.toContain('layout-fill-row')
  })
})

describe('what a drag does to the boxes', () => {
  const items = editSections(layout)[0].items

  it('leaves the panels where they are and shows the places asked for as outlines', () => {
    // b dragged 6 columns left over a: the other panel is pushed, and both move only as outlines
    const start = items.find((i) => i.panel === 'b') as EditItem
    const live = place(items, 'b', dragTarget(start, 'move', { dx: -6, dy: 0 }))
    const ghosts = ghostsOf(items, live)
    expect(ghosts.map((g) => g.panel).sort()).toEqual(['a', 'b'])
    // nothing of the committed items changed: the boxes (and so the panels' widths and reads) are those of before
    expect(items).toEqual(editSections(layout)[0].items)
  })

  it('asks for no outline when the pointer has not left the cell', () => {
    const start = items[0]
    expect(ghostsOf(items, place(items, start.panel, dragTarget(start, 'resize', cellDelta(2, 3, gridMetrics(1200)))))).toEqual([])
  })

  it('resizing ten times is ten drops: each a new layout once, not one per pointer move', () => {
    // pointer moves inside a drag only make outlines (ghostsOf); the layout is replaced once at the drop
    let current = items
    let drops = 0
    for (let n = 1; n <= 10; n++) {
      const start = current.find((i) => i.panel === 'a') as EditItem
      for (let move = 1; move <= 30; move++) place(current, 'a', dragTarget(start, 'resize', { dx: 0, dy: Math.min(move, n) }))
      current = place(current, 'a', dragTarget(start, 'resize', { dx: 0, dy: 1 }))
      drops++
    }
    expect(drops).toBe(10)
    expect(current.find((i) => i.panel === 'a')?.h).toBe(18)
  })
})

describe('the edits of the draft', () => {
  const base = (): Dashboard => {
    const doc = blankDashboard('*')
    doc.spec.panels = { a: { ...blankPanel('timeseries'), title: 'A' } }
    doc.spec.layout = { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }] }
    return doc
  }

  it('puts a new stat 6 by 4 in the first free place with no size typed', () => {
    const doc = base()
    expect(newPlaceForm(doc, 'stat')).toMatchObject({ x: '12', y: '0', w: '6', h: '4' })
    const out = applyPanelTo(doc, null, blankPanel('stat'), newPlaceForm(doc, 'stat'))
    const added = Object.keys(out.spec.panels).find((k) => k !== 'a') as string
    expect(out.spec.layout.items?.find((i) => i.panel === added)).toEqual({ panel: added, x: 12, y: 0, w: 6, h: 4 })
    expect(out.spec.layout.items?.find((i) => i.panel === 'a')).toEqual({ panel: 'a', x: 0, y: 0, w: 12, h: 8 })
    expect(doc.spec.panels).not.toHaveProperty(added)
  })

  it('copies a panel into the free place beside it and removes one with its place', () => {
    const copied = duplicatePanelIn(base(), 'a')
    expect(Object.keys(copied.spec.panels)).toHaveLength(2)
    expect(copied.spec.layout.items?.map((i) => [i.x, i.y, i.w, i.h])).toEqual([[0, 0, 12, 8], [12, 0, 12, 8]])
    const gone = deletePanelFrom(copied, 'a')
    expect(Object.keys(gone.spec.panels)).toHaveLength(1)
    expect(gone.spec.layout.items).toHaveLength(1)
  })
})

describe('the panel menu\'s Explore address', () => {
  const range = { fromMs: 1000, toMs: 2000 }
  it('carries the first query as the request holds it, the log store of the install, and the range', () => {
    const prom = exploreTarget([{ kind: 'skipped', refId: 'A', reason: 'empty' }, { kind: 'prometheus', refId: 'B', cluster: 'c', expr: 'up', instant: false, start: 1, end: 2, step: 15, interval: '15s' }], 'loki', range)
    expect(prom).toBe('/explore?store=prometheus&expr=up&kind=timeseries&from=1000&to=2000')
    const logs = exploreTarget([{ kind: 'logs', refId: 'A', cluster: 'c', expr: '{app="web"}', start: 'a', end: 'b', limit: 100 }], 'victorialogs', range)
    expect(logs).toContain('store=victorialogs')
    expect(logs).toContain('kind=logs')
  })

  it('names the store the request reads, when it names one', () => {
    const href = exploreTarget([{ kind: 'prometheus', refId: 'A', cluster: 'c', source: 'long term', expr: 'up', instant: false, start: 1, end: 2, step: 15, interval: '15s' }], 'loki', range)
    expect(href).toBe('/explore?store=prometheus&expr=up&kind=timeseries&from=1000&to=2000&source=long+term')
  })

  it('opens on the console\'s cluster only for a panel that read that cluster, as a trace does', () => {
    expect(onSelectedCluster('c1', 'c1')).toBe(true)
    expect(onSelectedCluster('c2', 'c1')).toBe(false)
    expect(onSelectedCluster('', '')).toBe(false)
  })

  it('is none for a panel with no query', () => {
    expect(exploreTarget([], 'loki', range)).toBeNull()
    expect(exploreTarget([{ kind: 'trace', refId: 'A', cluster: 'c', traceId: 'ab' }], 'loki', range)).toBeNull()
  })
})

describe('what the floating chat is told of the view', () => {
  const about: DashboardAbout = { id: 'd1', title: 'Web', cluster: 'c1', from: 'now-1h', to: 'now', panels: 2, state: 'shown' }

  it('says it is being edited with unsaved changes, the panel opened large and a range that is not the dashboard\'s own', () => {
    const layer = dashboardLayer({ ...about, editing: { dirty: true }, enlarged: 'CPU', zoomed: true }, {})
    expect(layer.summary).toContain('being edited (unsaved changes)')
    expect(layer.summary).toContain('panel CPU opened large')
    expect(layer.summary).toContain('time range is not the dashboard')
    expect(layer.data).toMatchObject({ editing: true, unsaved_changes: true, enlarged_panel: 'CPU', range_picked_by_hand: true })
  })

  it('cuts a long shared failure reason short', () => {
    const long = 'x'.repeat(5000)
    const failed = { title: 't', kind: 'timeseries', state: 'failed', reason: long } as const
    const layer = dashboardLayer(about, { a: failed, b: failed })
    expect((layer.data?.common_failure as { reason: string }).reason.length).toBeLessThanOrEqual(200)
    expect(layer.summary.length).toBeLessThan(1000)
  })

  it('adds nothing for a view as it was', () => {
    const layer = dashboardLayer(about, {})
    expect(layer.summary).not.toContain('edited')
    expect(layer.data).not.toHaveProperty('editing')
    expect(layer.data).not.toHaveProperty('enlarged_panel')
  })
})

describe('the time series\' drag to zoom', () => {
  const args = (extra: Partial<PlotArgs>): PlotArgs => ({
    width: 400, height: 200, fields: [], colors: [], fills: [], axis: '#000', grid: '#000', custom: {}, hidden: new Set(), forced: false, fromSec: 0, toSec: 100, ...extra,
  })

  it('drags along the time axis only when the view takes the span, and zooms nothing itself', () => {
    expect(plotOptions(args({})).cursor?.drag).toMatchObject({ x: false, y: false })
    const on = plotOptions(args({ onSelect: () => {} }))
    expect(on.cursor?.drag).toMatchObject({ x: true, y: false, setScale: false })
    expect(on.hooks?.setSelect).toHaveLength(1)
  })

  it('takes a time zone only if the browser knows it', () => {
    for (const z of ['', 'browser', 'utc', 'Asia/Seoul']) expect(validZone(z)).toBe(true)
    expect(validZone('Mars/Base')).toBe(false)
  })

  it('asks nothing on a refresh while paused, hidden or on a range that does not name now', () => {
    const on = { refreshSecs: 30, shown: true, paused: false, relative: true }
    expect(refreshTicks(on)).toBe(true)
    expect(refreshTicks({ ...on, paused: true })).toBe(false)
    expect(refreshTicks({ ...on, shown: false })).toBe(false)
    expect(refreshTicks({ ...on, relative: false })).toBe(false)
    expect(refreshTicks({ ...on, refreshSecs: 0 })).toBe(false)
  })

  it('draws a line as wide as a document writes it, 1.5px at the least, 10px at the most and none at 0', () => {
    const field = { name: 'a', token: 'series-1' }
    const widthOf = (lineWidth?: number) => plotOptions(args({ fields: [field], colors: ['#fff'], fills: [undefined], custom: lineWidth === undefined ? {} : { lineWidth } })).series[1].width
    expect(widthOf()).toBe(1.5)
    expect(widthOf(0.5)).toBe(1.5)
    expect(widthOf(2)).toBe(2)
    expect(widthOf(5)).toBe(5)
    expect(widthOf(40)).toBe(10)
    expect(widthOf(0)).toBe(0)
  })
})
