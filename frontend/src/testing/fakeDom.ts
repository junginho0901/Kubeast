// A few DOM parts, enough for react-dom's client to render a panel and for a test to reach the handlers React gave an
// element (the vitest environment here is node: no document, no events). A test file installs it with
// `await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())` and then renders with createRoot.

export class FakeNode {
  [key: string]: unknown
  nodeType: number
  nodeName: string
  ownerDocument: unknown
  childNodes: FakeNode[] = []
  parentNode: FakeNode | null = null
  nodeValue: string | null = null
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  style: Record<string, string> = {}
  attributes: Record<string, string> = {}
  constructor(type: number, name: string, doc: unknown) {
    this.nodeType = type
    this.nodeName = name
    this.ownerDocument = doc
  }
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
  remove() { this.parentNode?.removeChild(this) }
  setAttribute(k: string, v: unknown) { this.attributes[k] = String(v) }
  getAttribute(k: string) { return this.attributes[k] ?? null }
  removeAttribute(k: string) { delete this.attributes[k] }
  addEventListener() {}
  removeEventListener() {}
  // an open CustomDropdown looks for its options to move the focus to; there is no focus to move here
  querySelectorAll() { return [] }
  // only the one selector the panels use here: [attribute="value"]
  querySelector(selector: string): FakeNode | null {
    const m = /^\[([\w-]+)="([^"]*)"\]$/.exec(selector)
    if (!m) return null
    return this.childNodes.flatMap((c) => walk(c)).find((n) => n.attributes[m[1]] === m[2]) ?? null
  }
}

/** The nodes under a node (itself first) in document order. */
export function walk(node: FakeNode): FakeNode[] {
  return [node, ...node.childNodes.flatMap(walk)]
}

/** The element with this data-testid, or undefined. */
export function byTestId(root: FakeNode, id: string): FakeNode | undefined {
  return walk(root).find((n) => n.attributes['data-testid'] === id)
}

/** The props React keeps on an element it made (its handlers among them). */
export function propsOf(node: FakeNode): Record<string, (...args: unknown[]) => unknown> & Record<string, unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  return (key ? node[key] : {}) as Record<string, (...args: unknown[]) => unknown> & Record<string, unknown>
}

export function installFakeDom(): void {
  const g = globalThis as Record<string, unknown>
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, body: null }
  document.createElement = (tag: string) => new FakeNode(1, tag.toUpperCase(), document)
  document.createElementNS = (_ns: string, tag: string) => new FakeNode(1, tag, document)
  document.createTextNode = (v: string) => Object.assign(new FakeNode(3, '#text', document), { nodeValue: v })
  document.container = () => new FakeNode(1, 'DIV', document)
  document.documentElement = new FakeNode(1, 'HTML', document)
  const window = Object.assign(new EventTarget(), {
    document,
    location: { search: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    HTMLIFrameElement: class {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  document.defaultView = window
  g.window = window
  g.document = document
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.getComputedStyle = () => ({ color: 'CanvasText' })
  g.ResizeObserver = class {
    private cb: (entries: unknown[]) => void
    constructor(cb: (entries: unknown[]) => void) { this.cb = cb }
    observe() { this.cb([{ contentRect: { width: 600, height: 200 } }]) }
    disconnect() {}
  }
}
