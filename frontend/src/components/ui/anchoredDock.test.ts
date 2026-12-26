// A menu or a Popover opened on the page stays clear of the Dock; one opened in a drawer or a modal is above it.
import { mount } from '@/testing/renderTest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, type CSSProperties } from 'react'
import { describe, expect, it } from 'vitest'
import { LayerContext } from '@/hooks/menuLayer'
import { useAnchored, widthBesideSplit } from './anchored'

const OWN = 200
// the drawing's fake node has no sizes of its own: the box is given them before it is placed
const sized = (el: object) => Object.defineProperties(el, {
  offsetWidth: { configurable: true, value: 160 },
  offsetHeight: { configurable: true, value: OWN, writable: true },
  scrollHeight: { configurable: true, value: OWN },
})

let style: CSSProperties = {}
function Box({ y, x = 10 }: { y: number; x?: number }) {
  const a = useAnchored({ at: { x, y }, onClose: () => {}, open: true })
  style = a.style
  return createElement('div', { ref: (el: HTMLDivElement | null) => { if (el) sized(el); a.ref.current = el } })
}

// the window is 800 high; dock = the Dock box as drawn, null where there is none
async function place(y: number, dock: { top: number; height: number } | null, layer: number | null = null, windowHeight = 800) {
  Object.assign(window, { innerWidth: 1280, innerHeight: windowHeight })
  Object.assign(document, { querySelector: (s: string) => (s === '[data-dock]' && dock ? { getBoundingClientRect: () => dock } : null) })
  const drawn = await mount(createElement(LayerContext.Provider, { value: layer }, createElement(Box, { y })))
  const at = { top: style.top as number, bottom: (style.top as number) + Math.min(OWN, style.maxHeight as number), maxHeight: style.maxHeight, zIndex: style.zIndex }
  await drawn.unmount()
  return at
}

describe('a box opened on the page, and the Split', () => {
  // the box is 160 wide, the window 1280, the Split 480: it begins at 800
  async function leftOf(x: number, layer: number | null = null) {
    Object.assign(window, { innerWidth: 1280, innerHeight: 800 })
    Object.assign(document, { querySelector: () => null })
    Object.assign(document.documentElement, { style: { getPropertyValue: () => '480px' } })
    const drawn = await mount(createElement(LayerContext.Provider, { value: layer }, createElement(Box, { y: 100, x })))
    const left = style.left
    await drawn.unmount()
    Object.assign(document.documentElement, { style: { getPropertyValue: () => '' } })
    return left
  }

  it('ends before the Split', async () => {
    expect(await leftOf(760)).toBe(800 - 160 - 8)
  })
  it('gives the width to the Split\'s edge to what places itself (a graph\'s values, a variable\'s list)', () => {
    Object.assign(window, { innerWidth: 1280 })
    Object.assign(document.documentElement, { style: { getPropertyValue: () => '480px' } })
    expect([widthBesideSplit(700, true), widthBesideSplit(900, true), widthBesideSplit(700, false)]).toEqual([800, 1280, 1280])
    Object.assign(document.documentElement, { style: { getPropertyValue: () => '' } })
  })
  it('has the whole window for an anchor in the Split, and in a drawer or a modal', async () => {
    expect(await leftOf(900)).toBe(900)
    expect(await leftOf(760, 1201)).toBe(760)
  })
})

describe('a box opened on the page, and the Dock', () => {
  it('opens upward where the open Dock would cover it', async () => {
    const at = await place(420, { top: 444, height: 356 })
    expect(at.bottom).toBeLessThanOrEqual(444)
    expect(at.top).toBeLessThan(420)
    expect(at.zIndex).toBeUndefined()
  })
  it('stays clear of the Taskbar with every window minimized', async () => {
    expect((await place(584, { top: 764, height: 36 })).bottom).toBeLessThanOrEqual(764)
  })
  it('has the whole window with no Dock, or a hidden one', async () => {
    expect((await place(420, null)).top).toBe(424)
    expect((await place(420, { top: 0, height: 0 })).top).toBe(424)
  })
  it('has the whole window in a drawer or a modal', async () => {
    expect((await place(420, { top: 444, height: 356 }, 1201)).top).toBe(424)
  })
  it('is drawn over the Dock on a screen too low for it', async () => {
    // 400 high: the Dock takes 336, 64 are left above it
    const at = await place(40, { top: 64, height: 336 }, null, 400)
    expect(at.zIndex).toBe(1101)
    expect(at.maxHeight).toBeGreaterThanOrEqual(OWN)
  })
  it('is drawn over the Dock when it was opened under its top edge', async () => {
    expect((await place(600, { top: 444, height: 356 })).zIndex).toBe(1101)
  })
})

// under 768px the style sheet moves a floating menu to the screen's foot, which the Dock covers
describe('a menu sheet of the page on a narrow screen', () => {
  const css = readFileSync(join(__dirname, '../../ui-components.css'), 'utf8')

  it('stands on the Dock and is no taller than the room above it', () => {
    expect(css).toMatch(/@media \(max-width: 767px\) \{\s*body > \.menu\.menu-float \{\s*bottom: var\(--app-dock-h, 0px\);\s*max-height: min\(70vh, calc\(100dvh - var\(--app-dock-h, 0px\)\)\) !important;/)
  })

  it('goes over the Dock on a short screen', () => {
    expect(css).toMatch(/\(max-height: 599px\) \{\s*body > \.menu\.menu-float \{\s*bottom: 0;[^}]*z-index: 1101 !important;/)
  })
})
