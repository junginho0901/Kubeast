import { afterEach, describe, expect, it, vi } from 'vitest'

// The cancel button waits for a read to be slow: a read under a second never shows it, and the dashboard's Refresh
// button becomes the one that cancels all after that second. Run in react-dom with a few DOM parts, as ScreenBoundary.test.ts does.

vi.hoisted(() => {
  class FakeNode {
    nodeType: number
    nodeName: string
    ownerDocument: unknown
    childNodes: FakeNode[] = []
    parentNode: FakeNode | null = null
    nodeValue: string | null = null
    namespaceURI = 'http://www.w3.org/1999/xhtml'
    style: Record<string, string> = {}
    attributes: Record<string, string> = {}
    constructor(type: number, name: string, doc: unknown) { this.nodeType = type; this.nodeName = name; this.ownerDocument = doc }
    get tagName() { return this.nodeName }
    get localName() { return this.nodeName.toLowerCase() }
    get firstChild() { return this.childNodes[0] ?? null }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null }
    get textContent(): string { return this.nodeType === 3 ? (this.nodeValue ?? '') : this.childNodes.map((c) => c.textContent).join('') }
    set textContent(v: string) {
      this.childNodes = []
      if (v) this.appendChild(Object.assign(new FakeNode(3, '#text', this.ownerDocument), { nodeValue: v }))
    }
    appendChild(c: FakeNode) { return this.insertBefore(c, null) }
    insertBefore(c: FakeNode, ref: FakeNode | null) {
      c.parentNode?.removeChild(c)
      const at = ref ? this.childNodes.indexOf(ref) : -1
      if (at < 0) this.childNodes.push(c)
      else this.childNodes.splice(at, 0, c)
      c.parentNode = this
      return c
    }
    removeChild(c: FakeNode) { this.childNodes = this.childNodes.filter((x) => x !== c); c.parentNode = null; return c }
    setAttribute(k: string, v: unknown) { this.attributes[k] = String(v) }
    removeAttribute(k: string) { delete this.attributes[k] }
    addEventListener() {}
    removeEventListener() {}
  }
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, body: null }
  document.createElement = (tag: string) => new FakeNode(1, tag.toUpperCase(), document)
  document.createElementNS = (_ns: string, tag: string) => new FakeNode(1, tag, document)
  document.createTextNode = (v: string) => Object.assign(new FakeNode(3, '#text', document), { nodeValue: v })
  document.container = () => new FakeNode(1, 'DIV', document)
  const window = Object.assign(new EventTarget(), {
    document,
    location: { search: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    HTMLIFrameElement: class {},
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/CustomDropdown', () => ({ default: () => null }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import RefreshControls from './RefreshControls'

interface Node { nodeName: string; attributes: Record<string, string>; childNodes: Node[] }
let root: Root | null = null
let container: Node | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container = null
  vi.useRealTimers()
})

const find = (at: Node, testId: string): Node | null => {
  if (at.attributes?.['data-testid'] === testId) return at
  for (const c of at.childNodes) {
    const found = find(c, testId)
    if (found) return found
  }
  return null
}

async function draw(busy: boolean, onCancel: () => void) {
  if (!root) {
    container = (document as unknown as { container: () => Node }).container()
    root = createRoot(container as unknown as Element)
  }
  await act(async () => {
    root!.render(createElement(RefreshControls, { refresh: '', paused: false, onRefresh: () => {}, onPause: () => {}, onNow: () => {}, busy, onCancel }))
  })
}

describe('the dashboard Refresh button while reads are on their way', () => {
  it('stays Refresh for the first second, then cancels all of them', async () => {
    vi.useFakeTimers()
    const cancelled = vi.fn()
    await draw(true, cancelled)
    expect(find(container!, 'dashboard-refresh')).not.toBeNull()
    expect(find(container!, 'dashboard-cancel')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(999) })
    expect(find(container!, 'dashboard-cancel')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(1) })
    const button = find(container!, 'dashboard-cancel')
    expect(button).not.toBeNull()
    expect(find(container!, 'dashboard-refresh')).toBeNull()
    const props = (button as unknown as Record<string, { onClick: () => void }>)[Object.keys(button!).find((k) => k.startsWith('__reactProps$'))!]
    await act(async () => { props.onClick() })
    expect(cancelled).toHaveBeenCalledTimes(1)
  })

  it('is Refresh again as soon as the reads end, and a read that ends within the second never showed the cancel', async () => {
    vi.useFakeTimers()
    await draw(true, () => {})
    await act(async () => { vi.advanceTimersByTime(500) })
    await draw(false, () => {})
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(find(container!, 'dashboard-cancel')).toBeNull()
    expect(find(container!, 'dashboard-refresh')).not.toBeNull()
  })
})
