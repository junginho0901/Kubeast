import { mount } from '@/testing/renderTest'
import { act, createElement, useLayoutEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DialogOverlay } from './DialogOverlay'
import Popover from './Popover'
import { Menu } from './Menu'
import { placeOutside } from './listOutside'

// The document's listeners, in the order added, so a key can be sent as the browser sends it.
let listeners: ((e: unknown) => void)[] = []
const doc = () => document as unknown as Record<string, unknown>

beforeEach(() => {
  listeners = []
  doc().addEventListener = (type: string, fn: (e: unknown) => void) => { if (type === 'keydown') listeners.push(fn) }
  doc().removeEventListener = (_type: string, fn: (e: unknown) => void) => { listeners = listeners.filter((l) => l !== fn) }
  doc().activeElement = null
})
afterEach(() => { doc().activeElement = null })

describe('windows over windows', () => {
  it('one Escape closes the top one only, also after the one under it was drawn again with a new onClose', async () => {
    const lower = vi.fn()
    let upperOpen = true
    const upper = vi.fn(() => { upperOpen = false })
    const both = (close: () => void) => createElement(DialogOverlay, { onClose: close, children: null })
    const draw = (lowerClose: () => void) => createElement('div', null, both(lowerClose), upperOpen ? createElement(DialogOverlay, { onClose: upper, children: null }) : null)
    const m = await mount(createElement('div', null, both(() => lower()), null))
    await m.render(draw(() => lower()))
    await m.render(draw(() => lower()))
    let stopped = false
    const e = { key: 'Escape', isComposing: false, stopPropagation() {}, stopImmediatePropagation() { stopped = true } }
    for (const listener of [...listeners]) {
      if (stopped || !listeners.includes(listener)) continue
      await act(async () => listener(e))
      // React draws between two listeners of a real key press
      if (!upperOpen) await m.render(draw(() => lower()))
    }
    expect(upper).toHaveBeenCalledOnce()
    expect(lower).not.toHaveBeenCalled()
    await m.unmount()
  })

  it('an Escape that ends a composition closes nothing', async () => {
    const close = vi.fn()
    const m = await mount(createElement(DialogOverlay, { onClose: close, children: null }))
    for (const listener of listeners) listener({ key: 'Escape', isComposing: true, stopPropagation() {} })
    expect(close).not.toHaveBeenCalled()
    await m.unmount()
  })

  it('gives the focus back to the opener though a control inside took it first', async () => {
    const opener = { focus: vi.fn(), isConnected: true }
    doc().activeElement = opener
    const Field = () => {
      useLayoutEffect(() => { doc().activeElement = { isConnected: true } }, [])
      return null
    }
    const m = await mount(createElement(DialogOverlay, { children: createElement(Field) }))
    await m.unmount()
    expect(opener.focus).toHaveBeenCalled()
  })
})

describe('a popover', () => {
  it('gives the focus back to its button when a pick closes it', async () => {
    const button = { focus: vi.fn(), contains: () => false, closest: () => null, getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }
    const box = (open: boolean) => createElement('div', null, open ? createElement(Popover, { anchorRef: { current: button as unknown as HTMLElement }, onClose: () => {}, children: 'x' }) : null)
    const m = await mount(box(true))
    await m.render(box(false))
    expect(button.focus).toHaveBeenCalled()
    await m.unmount()
  })
})

describe('a press outside an open menu', () => {
  const clicked = () => {
    const click = new Event('click', { cancelable: true })
    window.dispatchEvent(click)
    return click.defaultPrevented
  }
  it('closes it and eats that one click; a press on its button is left to the button', async () => {
    let press: ((e: unknown) => void)[] = []
    doc().addEventListener = (type: string, fn: (e: unknown) => void) => { if (type === 'mousedown') press.push(fn) }
    doc().removeEventListener = (_type: string, fn: (e: unknown) => void) => { press = press.filter((l) => l !== fn) }
    const onButton = {}
    const button = { focus() {}, contains: (n: unknown) => n === onButton, closest: () => null, getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }
    const close = vi.fn()
    const m = await mount(createElement(Menu, { 'aria-label': 'Rows', anchorRef: { current: button as unknown as HTMLElement }, onClose: close, children: null }))
    press.forEach((l) => l({ target: onButton, button: 0 }))
    expect(close).not.toHaveBeenCalled()
    expect(clicked()).toBe(false)
    press.forEach((l) => l({ target: {}, button: 0 }))
    expect(close).toHaveBeenCalledOnce()
    expect(clicked()).toBe(true)
    expect(clicked()).toBe(false)
    await m.unmount()
  })
})

describe('a list inside a popover', () => {
  it('is placed on the window, above its field when there is no room below', () => {
    expect(placeOutside({ top: 500, bottom: 532, left: 10, width: 200 }, 600, false)).toMatchObject({ side: 'up', style: { position: 'fixed', bottom: 100, width: 200, maxHeight: 260 } })
    expect(placeOutside({ top: 40, bottom: 72, left: 10, width: 200 }, 600, false)).toMatchObject({ side: 'down', style: { top: 72, maxHeight: 260 } })
  })
})
