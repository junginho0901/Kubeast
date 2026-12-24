import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { addDashboardsStrings } from '../strings'
import type { Spec } from '../model'
import { letGo, moveKey, sayStep, type Held } from './moveKeys'
import { cellDelta, dragTarget, gridMetrics } from './pointer'
import { place, type EditItem } from './layoutEdit'
import LayoutEditor from './LayoutEditor'

// The keyboard's way to drag a panel (pick up, move, resize, put down, put back) and what it says at each step, the
// pointer's cells, and the layout tab's markup: a move button per panel that says it is held, the hint it is read
// with, the live region, and 24 x 24 targets.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const two: EditItem[] = [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }, { panel: 'b', x: 0, y: 8, w: 12, h: 8 }]
const where = (items: EditItem[], p: string) => items.find((i) => i.panel === p)

describe('the keyboard drag', () => {
  it('picks a panel up with Space or Enter, and does nothing with another key before', () => {
    for (const key of [' ', 'Enter']) {
      const s = moveKey(null, two, 'a', key, false)
      expect(s.handled).toBe(true)
      expect(s.held).toEqual({ panel: 'a', start: two })
      expect(s.items).toBe(two)
      expect(s.said).toEqual({ what: 'pickedUp', at: { x: 0, y: 0, w: 12, h: 8 } })
    }
    for (const key of ['ArrowDown', 'Escape', 'a', 'Tab']) expect(moveKey(null, two, 'a', key, false)).toEqual({ held: null, items: two, handled: false })
  })

  it('moves the held panel past the one below and back, and says each place', () => {
    const held: Held = { panel: 'a', start: two }
    const down = moveKey(held, two, 'a', 'ArrowDown', false)
    expect([down.handled, down.held, where(down.items, 'a'), where(down.items, 'b')]).toEqual([true, held, { panel: 'a', x: 0, y: 8, w: 12, h: 8 }, { panel: 'b', x: 0, y: 0, w: 12, h: 8 }])
    expect(down.said).toEqual({ what: 'moved', at: { x: 0, y: 8, w: 12, h: 8 } })
    const right = moveKey(held, down.items, 'a', 'ArrowRight', false)
    expect(where(right.items, 'a')).toEqual({ panel: 'a', x: 1, y: 8, w: 12, h: 8 })
  })

  it('resizes with Shift and the arrows', () => {
    const held: Held = { panel: 'a', start: two }
    const wider = moveKey(held, two, 'a', 'ArrowRight', true)
    expect([wider.said?.what, where(wider.items, 'a')]).toEqual(['resized', { panel: 'a', x: 0, y: 0, w: 13, h: 8 }])
    const shorter = moveKey(held, wider.items, 'a', 'ArrowUp', true)
    expect(where(shorter.items, 'a')).toEqual({ panel: 'a', x: 0, y: 0, w: 13, h: 7 })
  })

  it('says the edge and keeps the items when the panel can go no further', () => {
    const held: Held = { panel: 'a', start: two }
    const s = moveKey(held, two, 'a', 'ArrowLeft', false)
    expect([s.handled, s.items, s.said?.what]).toEqual([true, two, 'edge'])
  })

  it('puts the panel down with Space or Enter, the moves standing', () => {
    const held: Held = { panel: 'a', start: two }
    const moved = moveKey(held, two, 'a', 'ArrowDown', false).items
    for (const key of [' ', 'Enter']) {
      const s = moveKey(held, moved, 'a', key, false)
      expect([s.held, s.items, s.said?.what, s.said?.at.y]).toEqual([null, moved, 'dropped', 8])
    }
    const blur = letGo(held, moved)
    expect([blur.held, blur.items, blur.said?.what]).toEqual([null, moved, 'dropped'])
    expect(letGo(null, moved).said).toBeUndefined()
  })

  it('puts the panel back where it was picked up with Escape', () => {
    const held: Held = { panel: 'a', start: two }
    let items = two
    for (const key of ['ArrowDown', 'ArrowRight', 'ArrowRight']) items = moveKey(held, items, 'a', key, false).items
    expect(where(items, 'a')).toEqual({ panel: 'a', x: 2, y: 8, w: 12, h: 8 })
    const s = moveKey(held, items, 'a', 'Escape', false)
    expect([s.held, s.items, s.said]).toEqual([null, two, { what: 'cancelled', at: { x: 0, y: 0, w: 12, h: 8 } }])
  })

  it('leaves a key on another panel to that panel while one is held', () => {
    const held: Held = { panel: 'a', start: two }
    const s = moveKey(held, two, 'b', ' ', false)
    expect(s.held).toEqual({ panel: 'b', start: two })
  })

  it('says each step in words, with columns and lines counted from 1, in English and Korean', () => {
    const at = { x: 2, y: 8, w: 12, h: 6 }
    expect(sayStep(i18n.getFixedT('en'), 'pickedUp', 'Requests', at)).toBe('Picked up Requests: column 3, line 9, 12 wide and 6 high.')
    expect(sayStep(i18n.getFixedT('en'), 'dropped', 'Requests', at)).toBe('Requests put down at column 3, line 9, 12 wide and 6 high.')
    expect(sayStep(i18n.getFixedT('en'), 'cancelled', 'Requests', at)).toBe('Requests put back at column 3, line 9.')
    expect(sayStep(i18n.getFixedT('en'), 'edge', 'Requests', at)).toBe('Requests goes no further that way.')
    expect(sayStep(i18n.getFixedT('ko'), 'moved', 'Requests', at)).toContain('3')
  })
})

describe('the pointer drag', () => {
  it('counts the pointer in whole cells of the grid', () => {
    const m = gridMetrics(1192)
    expect(m).toEqual({ colPx: 50, rowPx: 38 })
    expect(cellDelta(74, -20, m)).toEqual({ dx: 1, dy: -1 })
    expect(cellDelta(24, 18, m)).toEqual({ dx: 0, dy: 0 })
    expect(cellDelta(-251, 200, m)).toEqual({ dx: -5, dy: 5 })
  })

  it('moves the corner it holds, and the move goes through the same placing as the keyboard', () => {
    const start = { x: 0, y: 0, w: 12, h: 8 }
    expect(dragTarget(start, 'move', { dx: 3, dy: 8 })).toEqual({ x: 3, y: 8, w: 12, h: 8 })
    expect(dragTarget(start, 'resize', { dx: 30, dy: -20 })).toEqual({ x: 0, y: 0, w: 24, h: 1 })
    expect(place(two, 'a', dragTarget(start, 'move', { dx: 0, dy: 8 }))).toEqual(moveKey({ panel: 'a', start: two }, two, 'a', 'ArrowDown', false).items)
  })
})

describe('the layout tab', () => {
  const layout: Spec['layout'] = { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }, { panel: 'b', x: 12, y: 0, w: 12, h: 8 }], rows: [{ title: 'Pods', y: 8, collapsed: true, items: [{ panel: 'c', x: 0, y: 9, w: 24, h: 6 }] }] }
  // drawn once the catalog is loaded (the file's beforeAll): before it, the translation hook waits
  let html = ''
  beforeAll(() => {
    html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(LayoutEditor, {
      layout,
      panels: { a: { title: 'Requests', kind: 'timeseries' }, b: { title: 'Errors', kind: 'stat' }, c: { title: 'Pods', kind: 'table' } },
      onLayout: () => {}, onEdit: () => {}, onDuplicate: () => {}, onDelete: () => {},
    })))
  })

  it('gives each panel a move button read with the keyboard hint, not pressed until picked up', () => {
    const buttons = [...html.matchAll(/<button[^>]*data-testid="layout-move"[^>]*>/g)].map((m) => m[0])
    expect(buttons).toHaveLength(3)
    const hint = /<p id="([^"]+)"[^>]*>To move a panel with the keyboard/.exec(html)?.[1]
    expect(hint).toBeTruthy()
    for (const b of buttons) {
      expect(b).toContain('aria-pressed="false"')
      expect(b).toContain(`aria-describedby="${hint}"`)
      expect(b).toMatch(/aria-label="Move (Requests|Errors|Pods)"/)
    }
  })

  it('has a live region for the steps, each section named, a folded row said, and the boxes on their cells', () => {
    expect(html).toMatch(/<p role="status" aria-live="polite" class="sr-only" data-testid="layout-said"><\/p>/)
    expect(html).toContain('aria-label="Pods"')
    expect(html).toContain('folded when the dashboard opens')
    expect([...html.matchAll(/data-place="([^"]+)"/g)].map((m) => m[1])).toEqual(['0,0,12,8', '12,0,12,8', '0,0,24,6'])
    expect(html).toContain('grid-column:13 / span 12;grid-row:1 / span 8')
  })

  it('makes every button of a box a 24 x 24 target, with a name, and moves nothing by animation', () => {
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0])
    expect(buttons).toHaveLength(12)
    for (const b of buttons) {
      expect(b).toContain('btn-icon btn-small')
      expect(b).toMatch(/aria-label="[^"]+"/)
    }
    expect(html).not.toMatch(/\btransition\b|\banimate-/)
    expect(html).toContain('dash-edit-resize')
    expect([...html.matchAll(/data-testid="layout-resize"/g)]).toHaveLength(3)
    expect(html).toMatch(/<div aria-hidden="true" class="dash-edit-resize/)
  })
})
