import { afterEach, describe, expect, it, vi } from 'vitest'

// PanelBoundary holds one panel's drawing: a body that throws while it draws leaves a line and a button in its own place,
// the panel beside it is drawn as before, and a new answer or range draws it again. The tree runs in react-dom with a few
// DOM parts, as components/ScreenBoundary.test.ts does.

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
  })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import PanelBoundary from './PanelBoundary'

let root: Root | null = null
let container: { textContent: string } | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container = null
})

function Body({ throws }: { throws: boolean }) {
  if (throws) throw new RangeError('Maximum call stack size exceeded')
  return createElement('p', null, 'the drawing')
}

async function draw(answer: string, throws: boolean) {
  if (!root) {
    container = (document as unknown as { container: () => { textContent: string } }).container()
    root = createRoot(container as unknown as Element, { onCaughtError: () => {} })
  }
  await act(async () => {
    root!.render(createElement('div', null,
      createElement('p', null, 'the panel beside'),
      createElement(PanelBoundary, { resetKey: answer, children: createElement(Body, { throws }) })))
  })
  return container!.textContent
}

describe('PanelBoundary', () => {
  it('draws the body alone while it draws', async () => {
    expect(await draw('a', false)).toBe('the panel besidethe drawing')
  })

  it('leaves a line and a button in the place of a body that throws, and the panel beside is drawn as before', async () => {
    const text = await draw('a', true)
    expect(text).toBe('the panel besidedashboards.chart.drawFaileddashboards.chart.drawRetry')
  })

  it('draws the body again when the panel gets another answer, and not before', async () => {
    await draw('a', true)
    expect(await draw('a', false)).toContain('drawFailed')
    expect(await draw('b', false)).toBe('the panel besidethe drawing')
  })
})
