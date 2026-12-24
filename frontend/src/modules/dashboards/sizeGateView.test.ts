import { afterEach, describe, expect, it, vi } from 'vitest'

// The size gate's choice ("Show anyway") is kept for a viewKey, not for the counts: a panel that refreshes with another
// number of series stays drawn, and another view asks again. Run in react-dom with a few DOM parts, as ScreenBoundary.test.ts does.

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

import SizeGate from './SizeGate'

interface Node { nodeName: string; childNodes: Node[]; textContent: string }
let root: Root | null = null
let container: Node | null = null

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  container = null
})

const over = { nodes: 500, edges: 10 }
const within = { nodes: 3, edges: 10 }

async function draw(counts: { nodes: number; edges: number }, viewKey?: string) {
  if (!root) {
    container = (document as unknown as { container: () => Node }).container()
    root = createRoot(container as unknown as Element)
  }
  await act(async () => {
    root!.render(createElement(SizeGate, { counts, noun: 'series', viewKey, children: createElement('p', null, 'DRAWN') }))
  })
  return container!.textContent
}

function button(at: Node): Node | null {
  if (at.nodeName === 'BUTTON') return at
  for (const c of at.childNodes) {
    const found = button(c)
    if (found) return found
  }
  return null
}

async function showAnyway() {
  const b = button(container!)
  expect(b).not.toBeNull()
  const props = (b as unknown as Record<string, { onClick: () => void }>)[Object.keys(b!).find((k) => k.startsWith('__reactProps$'))!]
  await act(async () => { props.onClick() })
  return container!.textContent
}

describe('the size gate keeps "Show anyway" for the view', () => {
  it('holds an answer past the limits back and draws it after the button', async () => {
    expect(await draw(over, 'v1')).not.toContain('DRAWN')
    expect(await showAnyway()).toContain('DRAWN')
  })

  it('keeps the choice while the same view comes with other counts, as a refresh does', async () => {
    await draw(over, 'v1')
    await showAnyway()
    expect(await draw({ nodes: 501, edges: 12 }, 'v1')).toContain('DRAWN')
    expect(await draw(within, 'v1')).toContain('DRAWN')
  })

  it('asks again for another view', async () => {
    await draw(over, 'v1')
    await showAnyway()
    expect(await draw(over, 'v2')).not.toContain('DRAWN')
  })

  it('without a viewKey the choice is for those counts only', async () => {
    await draw(over)
    await showAnyway()
    expect(await draw({ nodes: 501, edges: 12 })).not.toContain('DRAWN')
  })
})
