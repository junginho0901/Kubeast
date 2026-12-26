// An open list (Select, SuggestInput, NamespacePicker, the calendar and the clock) takes its room from above the Dock.
import { mount } from '@/testing/renderTest'
import { createElement, useRef } from 'react'
import { describe, expect, it } from 'vitest'
import { LayerContext } from '@/hooks/menuLayer'
import { useListPlace, usePopoverPlace } from './anchored'
import { placeOutside } from './listOutside'

interface Scene { y: number; list: number; dock: number | null; layer?: number | null; auto?: boolean; split?: number; x?: number; wide?: number }

// the window is 800 high; the field is 32 high at y; dock = the Dock's top edge
async function open({ y, list, dock, layer = null, auto = false, split = 0, x = 10, wide = 200 }: Scene) {
  Object.assign(document.documentElement, { style: { getPropertyValue: (name: string) => (name === '--app-split-w' && split ? `${split}px` : '') } })
  Object.assign(window, { innerWidth: 1280, innerHeight: 800 })
  Object.assign(document, { querySelector: (s: string) => (s === '[data-dock]' && dock !== null ? { getBoundingClientRect: () => ({ top: dock, height: 800 - dock }) } : null) })
  const panelStyle: Record<string, string> = {}
  const got = { side: '', maxHeight: null as number | null, classes: '', panelStyle }
  function Box() {
    const box = useRef<HTMLElement | null>({ getBoundingClientRect: () => ({ top: y, bottom: y + 32, left: x, width: 200 }), parentElement: null } as unknown as HTMLElement)
    const inner = useRef<HTMLElement | null>({ scrollHeight: list, offsetHeight: list, offsetWidth: wide, style: panelStyle } as unknown as HTMLElement)
    Object.assign(got, useListPlace(true, box, inner, auto, 1))
    got.classes = usePopoverPlace(true, box, inner)
    return null
  }
  const drawn = await mount(createElement(LayerContext.Provider, { value: layer }, createElement(Box)))
  await drawn.unmount()
  return got
}

describe('a list and the Dock', () => {
  it('stays downward where the room above the Dock holds it', async () => {
    const at = await open({ y: 100, list: 200, dock: 444 })
    expect([at.side, at.maxHeight]).toEqual(['down', null])
    expect(at.classes).toContain('top-full')
    expect(at.panelStyle.maxHeight).toBeUndefined()
  })
  it('opens upward where the Dock would cover it', async () => {
    const at = await open({ y: 380, list: 200, dock: 444 })
    expect([at.side, at.maxHeight]).toEqual(['up', null])
    expect(at.classes).toContain('bottom-full')
  })
  it('is cut to the larger side, and scrolls, where neither holds it', async () => {
    const at = await open({ y: 200, list: 330, dock: 444 })
    expect([at.side, at.maxHeight]).toEqual(['down', 444 - 232 - 8])
    expect(at.panelStyle).toEqual({ maxHeight: '204px', overflowY: 'auto' })
  })
  it('is left as it was with no Dock', async () => {
    const at = await open({ y: 700, list: 200, dock: null })
    expect([at.side, at.maxHeight]).toEqual(['down', null])
    expect(at.panelStyle.maxHeight).toBeUndefined()
  })
  it('has the whole window in a drawer or a modal', async () => {
    const at = await open({ y: 380, list: 200, dock: 444, layer: 1201, auto: true })
    expect([at.side, at.maxHeight]).toEqual(['down', null])
    expect(at.classes).toContain('top-full')
  })
  it('keeps left of the Split, which begins at 800 here', async () => {
    const at = await open({ y: 100, list: 200, dock: 764, split: 480, x: 560, wide: 320 })
    expect(at.panelStyle.translate).toBe('-88px')
    expect(at.classes).toContain('right-0')
  })
  it('stays where it is with no Split, where it ends before it, and for a field in the Split', async () => {
    for (const scene of [{ split: 0, x: 560 }, { split: 480, x: 100 }, { split: 480, x: 900 }]) {
      const at = await open({ y: 100, list: 200, dock: 764, wide: 320, ...scene })
      expect(at.panelStyle.translate).toBeUndefined()
      expect(at.classes).toContain('left-0')
    }
  })
  it('has the whole window for a field in the Dock', async () => {
    const at = await open({ y: 480, list: 200, dock: 444 })
    expect([at.side, at.maxHeight]).toEqual(['down', null])
    expect((await open({ y: 700, list: 200, dock: 444 })).side).toBe('up')
  })
  it('hangs a list placed on the window from the window, whatever its room', () => {
    expect(placeOutside({ top: 400, bottom: 432, left: 10, width: 200 }, 440, false, 800)).toMatchObject({ side: 'up', style: { bottom: 400, maxHeight: 260 } })
  })
})
