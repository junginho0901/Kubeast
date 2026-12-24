import { describe, expect, it, vi } from 'vitest'
import { firstFocus, focusables, keepTabIn } from './focusables'

// The YAML tab of the detail drawer: Monaco puts a hidden, read-only input (tabindex -1) right after the place that takes
// the focus in its editor. It was counted as a Tab stop after the editor, so Tab from the editor was left to the browser,
// which skips that input and took the focus out of the drawer to the floating chat's button (W3C APG Dialog (Modal)).

class Page {
  order: El[] = []
  active: El | null = null
  // tabIndex: what the browser gives the element (0 for a control or tabindex="0", -1 for tabindex="-1")
  el(name: string, parent: El | null, tabIndex: number, matched = true) {
    return new El(this, name, parent, tabIndex, matched)
  }
}

class El {
  isConnected = true
  dataset = {}
  focus = vi.fn(() => { this.page.active = this })
  constructor(public page: Page, public name: string, public parent: El | null, public tabIndex: number, public matched: boolean) {
    page.order.push(this)
  }
  contains(node: unknown): boolean {
    for (let el = node as El | null; el; el = el.parent) if (el === this) return true
    return false
  }
  compareDocumentPosition(other: El): number {
    return this.page.order.indexOf(other) > this.page.order.indexOf(this) ? 4 : 2
  }
  // the selector's matches: a textarea matches whatever its tabindex
  querySelectorAll() { return this.page.order.filter((el) => el !== this && this.contains(el) && el.matched) }
  getClientRects() { return [{}] }
}

// The drawer on its YAML tab, the editor its last control, and the floating chat's button after it in the page.
function scene() {
  const page = new Page()
  const drawer = page.el('drawer', null, -1, false)
  const close = page.el('close', drawer, 0)
  const edit = page.el('edit', drawer, 0)
  const editor = page.el('editor', drawer, 0)
  const hidden = page.el('hidden input', drawer, -1)
  const chatButton = page.el('chat button', null, 0)
  return { page, drawer, close, edit, editor, hidden, chatButton }
}

const as = <T>(el: unknown) => el as T
const tabKey = (shiftKey = false) => {
  const e = { shiftKey, defaultPrevented: false, preventDefault: vi.fn(() => { e.defaultPrevented = true }) }
  return e
}

describe('Tab stops', () => {
  it('leave out a control the browser\'s Tab skips (a negative tabIndex), as Monaco\'s hidden input', () => {
    const s = scene()
    expect(focusables(as(s.drawer)).map((el) => as<El>(el).name)).toEqual(['close', 'edit', 'editor'])
  })

  it('leave out a control inside an inert box, as the links of a folded menu group', () => {
    const s = scene()
    ;(s.editor as unknown as { closest: (q: string) => unknown }).closest = (q) => (q === '[inert]' ? s.drawer : null)
    expect(focusables(as(s.drawer)).map((el) => as<El>(el).name)).toEqual(['close', 'edit'])
  })

  it('Tab from the editor, the last stop, goes round to the first and not out to the chat button', () => {
    const s = scene()
    s.page.active = s.editor
    const e = tabKey()
    keepTabIn(as(s.drawer), e, as(s.editor))
    expect(e.preventDefault).toHaveBeenCalledOnce()
    expect(s.page.active).toBe(s.close)
  })

  it('Shift+Tab from the first stop lands on the editor, not on the hidden input', () => {
    const s = scene()
    s.page.active = s.close
    const e = tabKey(true)
    keepTabIn(as(s.drawer), e, as(s.close))
    expect(e.preventDefault).toHaveBeenCalledOnce()
    expect(s.page.active).toBe(s.editor)
  })

  it('between stops the move stays the browser\'s', () => {
    const s = scene()
    const e = tabKey()
    keepTabIn(as(s.drawer), e, as(s.edit))
    expect(e.preventDefault).not.toHaveBeenCalled()
  })

  it('a window does not open on a control out of the Tab order', () => {
    const page = new Page()
    const box = page.el('window', null, -1, false)
    page.el('skipped', box, -1)
    const close = page.el('close', box, 0)
    expect(firstFocus(as(box))).toBe(close)
  })
})
