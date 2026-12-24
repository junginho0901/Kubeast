import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'

import { ClickNavigate, useClickMenu } from './useClickMenu'
import type { ValueItems } from './valueItems'

// A click on a drawn value (a bar, a state span, a candle) follows the link marked one click with no menu, as a time
// series point and a table row do; with no such link, or where the view gives no navigate (the edit mode), it opens the menu.

const oneClick: ValueItems = { chips: [], links: [{ title: 'Open', target: { kind: 'console', path: '/dashboards/d-2', cluster: 'c' }, newTab: false, oneClick: true }] }
const plain: ValueItems = { chips: [], links: [{ title: 'Open', target: { kind: 'console', path: '/dashboards/d-2', cluster: 'c' }, newTab: false }] }

// the click is made while the probe renders: following needs no state, so a render is enough to see what it did
function click(items: ValueItems, navigate: ((p: string) => void) | undefined): string {
  const Probe = () => {
    const { show, menu } = useClickMenu('probe-menu')
    show({ clientX: 1, clientY: 1 }, () => items, 'header')
    return menu
  }
  try {
    renderToStaticMarkup(createElement(ClickNavigate.Provider, { value: navigate }, createElement(Probe)))
    return 'rendered'
  } catch {
    return 'menu-opened'
  }
}

describe('a click on a drawn value with a one-click link', () => {
  it('follows the link with no menu where the view navigates', () => {
    const went: string[] = []
    expect(click(oneClick, (p) => went.push(p))).toBe('rendered')
    expect(went).toEqual(['/dashboards/d-2'])
  })

  it('opens the menu for a link not marked one click', () => {
    const went: string[] = []
    expect(click(plain, (p) => went.push(p))).toBe('menu-opened')
    expect(went).toEqual([])
  })

  it('opens the menu where the view gives no navigate', () => {
    expect(click(oneClick, undefined)).toBe('menu-opened')
  })
})
