import { vi } from 'vitest'

// The few DOM parts react-dom needs to draw a tree in a test, as ScreenBoundary.test.ts and sizeGateView.test.ts have them
// (the repository has no DOM test library). A test file imports this first, before react-dom/client, and draws with mount():
// what a screen passes on to the parts the other tests hold is then seen in what is drawn, and a click calls the onClick
// react put on the node.

export interface FakeNode {
  nodeType: number
  nodeName: string
  childNodes: FakeNode[]
  parentNode: FakeNode | null
  nodeValue: string | null
  style: Record<string, string>
  attributes: Record<string, string>
  textContent: string
  [key: string]: unknown
}

const live = vi.hoisted(() => {
  interface Linked { parentNode: Linked | null; attributes: Record<string, string> }
  const withTestId = (from: Linked, id: string): Linked | null => {
    for (let n: Linked | null = from; n; n = n.parentNode) if (n.attributes['data-testid'] === id) return n
    return null
  }
  class Node {
    nodeType: number
    nodeName: string
    ownerDocument: unknown
    childNodes: Node[] = []
    parentNode: Node | null = null
    nodeValue: string | null = null
    namespaceURI = 'http://www.w3.org/1999/xhtml'
    style: Record<string, unknown> = {
      setProperty(this: Record<string, unknown>, k: string, v: string) { this[k] = v },
      removeProperty(this: Record<string, unknown>, k: string) { delete this[k] },
    }
    attributes: Record<string, string> = {}
    // react-dom reads a <select>'s options when it sets its value; an empty list leaves the choice to the controlled value
    options: unknown[] = []
    constructor(type: number, name: string, doc: unknown) { this.nodeType = type; this.nodeName = name; this.ownerDocument = doc }
    get tagName() { return this.nodeName }
    get localName() { return this.nodeName.toLowerCase() }
    get firstChild() { return this.childNodes[0] ?? null }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null }
    get textContent(): string { return this.nodeType === 3 ? (this.nodeValue ?? '') : this.childNodes.map((c) => c.textContent).join('') }
    set textContent(v: string) {
      this.childNodes = []
      if (v) this.appendChild(Object.assign(new Node(3, '#text', this.ownerDocument), { nodeValue: v }))
    }
    appendChild(c: Node) { return this.insertBefore(c, null) }
    insertBefore(c: Node, ref: Node | null) {
      c.parentNode?.removeChild(c)
      const at = ref ? this.childNodes.indexOf(ref) : -1
      if (at < 0) this.childNodes.push(c)
      else this.childNodes.splice(at, 0, c)
      c.parentNode = this
      return c
    }
    removeChild(c: Node) { this.childNodes = this.childNodes.filter((x) => x !== c); c.parentNode = null; return c }
    remove() { this.parentNode?.removeChild(this) }
    setAttribute(k: string, v: unknown) { this.attributes[k] = String(v) }
    removeAttribute(k: string) { delete this.attributes[k] }
    getAttribute(k: string) { return this.attributes[k] ?? null }
    addEventListener() {}
    removeEventListener() {}
    focus() {}
    // an open CustomDropdown looks for its options to move the focus to; there is no focus to move here
    querySelectorAll() { return [] }
    querySelector() { return null }
    contains(other: Node | null): boolean {
      for (let n = other; n; n = n.parentNode) if (n === this) return true
      return false
    }
    closest(selector: string): Node | null {
      const id = /^\[data-testid="([^"]+)"\]$/.exec(selector)?.[1]
      return id ? (withTestId(this, id) as Node | null) : null
    }
    getBoundingClientRect() { return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 } }
    clientWidth = 0
    clientHeight = 0
    offsetHeight = 0
  }
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, visibilityState: 'visible' }
  document.createElement = (tag: string) => new Node(1, tag.toUpperCase(), document)
  document.createElementNS = (_ns: string, tag: string) => new Node(1, tag, document)
  document.querySelector = () => null
  document.createTextNode =(v: string) => Object.assign(new Node(3, '#text', document), { nodeValue: v })
  document.body = new Node(1, 'BODY', document)
  document.documentElement = new Node(1, 'HTML', document)
  const window = Object.assign(new EventTarget(), {
    document,
    location: { search: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    HTMLIFrameElement: class {},
    innerWidth: 1000,
    innerHeight: 800,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
  })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // the chart library reads these as it is loaded
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  Object.assign(window, { devicePixelRatio: 1, matchMedia })
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('getComputedStyle', () => ({ borderTopWidth: '0', borderBottomWidth: '0', color: '' }))
  return { Node, document }
})

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import SnackbarProvider from '@/components/ui/Snackbar'

// a screen gets the snackbar from App
const provided = (el: ReactElement) => createElement(SnackbarProvider, null, el)

const node = (): FakeNode => new live.Node(1, 'DIV', live.document) as unknown as FakeNode
const body = () => (live.document as { body: FakeNode }).body

export interface Mounted {
  container: FakeNode
  /** draws the tree again (a new element in the same root) */
  render: (el: ReactElement) => Promise<void>
  /** the text of what is drawn, and of what a portal put on the page */
  text: () => string
  /** the first node with this data-testid (the container's, then the page's), or null */
  find: (testId: string) => FakeNode | null
  findAll: (pred: (n: FakeNode) => boolean) => FakeNode[]
  /** calls the onClick react put on the node */
  click: (n: FakeNode | null) => Promise<void>
  /** the props react holds on the node (what its element was given) */
  props: (n: FakeNode | null) => Record<string, unknown>
  /** a change event with a value on the node (a controlled input) */
  change: (n: FakeNode | null, value: string) => Promise<void>
  /** lets the reads that are on their way finish and the tree draw what they gave */
  settle: () => Promise<void>
  unmount: () => Promise<void>
}

const propsOf = (n: FakeNode) => n[Object.keys(n).find((k) => k.startsWith('__reactProps$')) ?? ''] as Record<string, (...a: unknown[]) => void> | undefined

function walk(at: FakeNode, pred: (n: FakeNode) => boolean, out: FakeNode[]) {
  if (pred(at)) out.push(at)
  for (const c of at.childNodes) walk(c, pred, out)
}

export async function mount(el: ReactElement): Promise<Mounted> {
  const container = node()
  const root: Root = createRoot(container as unknown as Element)
  await act(async () => { root.render(provided(el)) })
  const findAll = (pred: (n: FakeNode) => boolean) => {
    const out: FakeNode[] = []
    walk(container, pred, out)
    walk(body(), pred, out)
    return out
  }
  return {
    container,
    render: async (next) => { await act(async () => { root.render(provided(next)) }) },
    text: () => container.textContent + body().textContent,
    find: (testId) => findAll((n) => n.attributes?.['data-testid'] === testId)[0] ?? null,
    findAll,
    click: async (n) => {
      const onClick = n && propsOf(n)?.onClick
      if (!onClick) throw new Error('no onClick on the node')
      await act(async () => { onClick({ preventDefault() {}, stopPropagation() {} }) })
    },
    props: (n) => (n ? (propsOf(n) as Record<string, unknown> | undefined) : undefined) ?? {},
    change: async (n, value) => {
      const onChange = n && propsOf(n)?.onChange
      if (!onChange) throw new Error('no onChange on the node')
      await act(async () => { onChange({ target: { value }, currentTarget: { value } }) })
    },
    settle: async () => {
      for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
    },
    unmount: async () => {
      await act(async () => { root.unmount() })
      body().childNodes = []
    },
  }
}
