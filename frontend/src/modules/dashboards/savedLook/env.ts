// What the saved-look tests add to the fake DOM so that uPlot itself and every panel body draw in node: element sizes,
// a canvas context and Path2D that write down their calls, colours read back as the CSS they were given (so a colour
// token shows in the drawing), and one locale and time zone whatever the machine's are.

import { installFakeDom, FakeNode } from '@/testing/fakeDom'

type Any = Record<string, unknown>

const num = (v: number) => (Number.isFinite(v) ? String(Math.round(v * 100) / 100) : String(v))

/** A value of a canvas call as text. */
function arg(v: unknown): string {
  if (typeof v === 'number') return num(v)
  if (typeof v === 'string') return JSON.stringify(v)
  if (v instanceof RecordedPath) return `path[${v.ops.join(';')}]`
  if (v instanceof Gradient) return v.toString()
  if (Array.isArray(v)) return `[${v.map(arg).join(',')}]`
  return typeof v === 'object' && v ? 'object' : String(v)
}

export class RecordedPath {
  ops: string[] = []
  constructor(from?: unknown) { if (from instanceof RecordedPath) this.ops = [...from.ops] }
  addPath(p: RecordedPath) { this.ops.push(...p.ops) }
}
for (const name of ['moveTo', 'lineTo', 'arc', 'arcTo', 'rect', 'roundRect', 'closePath', 'bezierCurveTo', 'quadraticCurveTo', 'ellipse']) {
  ;(RecordedPath.prototype as unknown as Any)[name] = function (this: RecordedPath, ...a: unknown[]) { this.ops.push(`${name} ${a.map(arg).join(',')}`) }
}

class Gradient {
  stops: string[] = []
  constructor(readonly at: string) {}
  addColorStop(o: number, c: string) { this.stops.push(`${num(o)}:${c}`) }
  toString() { return `gradient(${this.at} ${this.stops.join(' ')})` }
}

/** The calls made on every canvas since the last clear, in order. */
export const canvasLog: string[] = []

function context(): unknown {
  const state: Any = {}
  const calls: Any = {
    measureText: (t: string) => ({ width: String(t).length * 6 }),
    createLinearGradient: (...a: number[]) => new Gradient(a.map(num).join(',')),
    createRadialGradient: (...a: number[]) => new Gradient(a.map(num).join(',')),
    createPattern: () => 'pattern',
    getLineDash: () => [],
  }
  return new Proxy(state, {
    get: (t, key: string) => {
      if (key in calls) return calls[key]
      if (key in t) return t[key]
      return (...a: unknown[]) => { canvasLog.push(`${key} ${a.map(arg).join(',')}`) }
    },
    set: (t, key: string, v) => { t[key] = v; canvasLog.push(`${key}=${arg(v)}`); return true },
  })
}

export const WIDTH = 600
export const HEIGHT = 240
const box = () => ({ x: 0, y: 0, left: 0, top: 0, width: WIDTH, height: HEIGHT, right: WIDTH, bottom: HEIGHT })

function styleObject(): Any {
  const style: Any = {}
  Object.defineProperties(style, {
    setProperty: { value: (k: string, v: unknown) => { style[k] = v } },
    getPropertyValue: { value: (k: string) => style[k] ?? '' },
    removeProperty: { value: (k: string) => { delete style[k] } },
  })
  return style
}

export function installLookDom(): void {
  process.env.TZ = 'UTC'
  installFakeDom()
  const proto = FakeNode.prototype as unknown as Any
  const g = globalThis as unknown as Any
  const doc = g.document as Any
  const make = (node: FakeNode) => {
    node.style = styleObject() as never
    return node
  }
  const createElement = doc.createElement as (tag: string) => FakeNode
  const createElementNS = doc.createElementNS as (ns: string, tag: string) => FakeNode
  doc.createElement = (tag: string) => make(createElement(tag))
  doc.createElementNS = (ns: string, tag: string) => make(createElementNS(ns, tag))
  doc.body = make(new FakeNode(1, 'BODY', doc))
  Object.assign(proto, {
    getBoundingClientRect: box,
    getContext(this: Any) { return (this.__ctx ??= context()) },
    contains(this: FakeNode, other: FakeNode | null) { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false },
    closest: () => null,
    focus: () => {},
    blur: () => {},
    scrollIntoView: () => {},
    scrollTo: () => {},
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    dispatchEvent: () => true,
    // what listens is kept, so that a press on a plot can be given to it
    addEventListener(this: Any, type: string, run: unknown) { (((this.__on ??= {}) as Record<string, unknown[]>)[type] ??= []).push(run) },
    removeEventListener(this: Any, type: string, run: unknown) { const on = this.__on as Record<string, unknown[]> | undefined; if (on?.[type]) on[type] = on[type].filter((x) => x !== run) },
    setAttributeNS(this: FakeNode, _ns: string, k: string, v: unknown) { this.setAttribute(k, v) },
    removeAttributeNS(this: FakeNode, _ns: string, k: string) { this.removeAttribute(k) },
  })
  const getter = (name: string, get: (this: FakeNode) => unknown) => Object.defineProperty(proto, name, { configurable: true, get })
  getter('clientWidth', () => WIDTH)
  getter('clientHeight', () => HEIGHT)
  getter('offsetWidth', () => WIDTH)
  getter('offsetHeight', () => HEIGHT)
  getter('scrollWidth', () => WIDTH)
  getter('scrollHeight', () => HEIGHT)
  getter('nextSibling', function () { const s = this.parentNode?.childNodes ?? []; return s[s.indexOf(this) + 1] ?? null })
  getter('parentElement', function () { return this.parentNode })
  getter('children', function () { return this.childNodes.filter((c) => c.nodeType === 1) })
  getter('classList', function () {
    const self = this as unknown as { className?: string }
    const list = () => (self.className ?? '').split(' ').filter(Boolean)
    return {
      add: (...c: string[]) => { self.className = [...new Set([...list(), ...c])].join(' ') },
      remove: (...c: string[]) => { self.className = list().filter((x) => !c.includes(x)).join(' ') },
      toggle: (c: string, on?: boolean) => { const has = list().includes(c); const want = on ?? !has; self.className = [...list().filter((x) => x !== c), ...(want ? [c] : [])].join(' '); return want },
      contains: (c: string) => list().includes(c),
    }
  })
  g.Path2D = RecordedPath
  for (const name of ['HTMLElement', 'Element', 'Node', 'SVGElement', 'HTMLCanvasElement', 'HTMLDivElement']) g[name] = FakeNode
  g.devicePixelRatio = 1
  g.matchMedia = (g.window as Any).matchMedia
  ;(g.window as Any).devicePixelRatio = 1
  ;(g.window as Any).innerWidth = 1280
  ;(g.window as Any).innerHeight = 800
  g.getComputedStyle = (el: { style?: Any } | undefined) => ({ color: (el?.style?.color as string) || 'CanvasText', paddingLeft: '0', paddingRight: '0', overflowY: 'visible', getPropertyValue: (k: string) => (el?.style?.[k] as string) ?? '' })
  g.requestAnimationFrame = () => 0
  g.cancelAnimationFrame = () => {}
  g.CustomEvent ??= class extends Event {}
  pinLocale()
}

// a date or a number written with no locale or zone of its own reads the machine's; here every machine reads en-US and UTC
function pinLocale(): void {
  for (const [proto, names] of [[Date.prototype, ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']], [Number.prototype, ['toLocaleString']]] as const) {
    for (const name of names) {
      const real = (proto as unknown as Record<string, (l?: unknown, o?: unknown) => string>)[name]
      ;(proto as unknown as Any)[name] = function (this: unknown, locales?: unknown, options?: unknown) {
        return real.call(this, locales ?? 'en-US', options)
      }
    }
  }
  const intl = Intl as unknown as Record<string, new (l?: unknown, o?: unknown) => object>
  for (const name of ['DateTimeFormat', 'NumberFormat', 'Collator', 'RelativeTimeFormat', 'PluralRules']) {
    const Real = intl[name]
    intl[name] = class extends (Real as new (...a: unknown[]) => object) {
      constructor(locales?: unknown, options?: unknown) { super(locales ?? 'en-US', options) }
    } as never
  }
}
