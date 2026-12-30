// One panel drawn the way a dashboard draws its body, written down as text: the DOM (SVG attributes and styles with
// it), every canvas call, the tooltips and menus a pointer brings up and the table's CSV.

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'

import { FakeNode, propsOf, walk } from '@/testing/fakeDom'
import { SnackbarContext } from '@/components/ui/snackbarContext'
import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import { loadPlaces } from '../transforms/places'
import { PANEL_BODIES } from '../panels/bodies'
import { csvOf } from '../panels/csv'
import { transformResult } from '../transforms'
import { FROM_MS, TO_MS, resultOf, type DataShape } from './data'
import { canvasLog, HEIGHT, WIDTH } from './env'
import { plots } from './plots'

const i18n = i18next.createInstance()
export async function initStrings(): Promise<void> {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
  // what a panel loads when first drawn is loaded before any: whether it is there must not depend on which panel came first
  await import('../panels/geomap/worldLand')
  await loadPlaces(['countries', 'usStates', 'airports'])
}

const q = (s: string) => JSON.stringify(s)

/** What a document asks for besides its panel: another shape of answer, what the dashboard hands the body, a press. */
export interface Draw {
  data?: DataShape
  // the dashboard's annotations
  annotations?: true
  // the dashboard's environment of value menus (without it a panel opens none)
  menus?: true
  // what is pressed after the drawing: the element with this data-testid, or a point of the plot
  press?: string | string[]
}

// sines, cosines and logarithms differ in their last places between machines: six places are kept
const rounded = (v: string) => v.replace(/-?\d+\.\d{7,}(?:e[-+]?\d+)?/g, (n) => String(Math.round(Number(n) * 1e6) / 1e6))

const ANNOTATIONS = [
  { t: FROM_MS / 1000 + 600, kind: 'rollout', text: 'web rolled out' },
  { t: FROM_MS / 1000 + 1200, tEnd: FROM_MS / 1000 + 1800, kind: 'note', text: 'maintenance' },
]

export function serialize(node: FakeNode, depth: number, out: string[]): void {
  const pad = ' '.repeat(depth)
  if (node.nodeType === 3) {
    if (node.nodeValue) out.push(pad + q(node.nodeValue))
    return
  }
  if (node.nodeType !== 1) return
  const any = node as unknown as Record<string, unknown>
  const attrs: Record<string, string> = { ...node.attributes }
  for (const key of ['className', 'value', 'checked', 'title', 'tabIndex', 'href', 'innerHTML', 'disabled', 'type', 'selected', 'indeterminate']) {
    const v = any[key]
    if (v !== undefined && v !== '' && typeof v !== 'function' && typeof v !== 'object') attrs[key === 'className' ? 'class' : key] = String(v)
  }
  const style = Object.entries(node.style).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => `${k}:${String(v)}`).sort().join(';')
  if (style) attrs.style = style
  const text = Object.keys(attrs).sort().map((k) => `${k}=${q(rounded(attrs[k]))}`).join(' ')
  out.push(`${pad}<${node.nodeName.toLowerCase()}${text ? ` ${text}` : ''}>`)
  for (const child of node.childNodes) serialize(child, depth + 1, out)
}

export const body = () => (document as unknown as { body: FakeNode }).body

export function snapshot(container: FakeNode): string[] {
  const out: string[] = []
  serialize(container, 0, out)
  if (body().childNodes.length > 0) {
    out.push('-- portal')
    serialize(body(), 0, out)
  }
  return out
}

/** The lines of `after` that are not in `before`, in order: what a pointer brought up or changed. */
function added(before: string[], after: string[]): string[] {
  const left = new Map<string, number>()
  for (const l of before) left.set(l, (left.get(l) ?? 0) + 1)
  return after.filter((l) => {
    const n = left.get(l) ?? 0
    if (n > 0) left.set(l, n - 1)
    return n === 0
  })
}

export const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 0)) })
}

const POINTER = ['onPointerEnter', 'onPointerMove', 'onMouseEnter', 'onMouseMove', 'onFocus'] as const

function eventAt(node: FakeNode, y = HEIGHT / 3) {
  return {
    clientX: WIDTH / 3, clientY: y, pageX: WIDTH / 3, pageY: y, currentTarget: node, target: node, pointerType: 'mouse', buttons: 0, button: 0, pointerId: 1,
    nativeEvent: { offsetX: WIDTH / 3, offsetY: y }, relatedTarget: null,
    preventDefault: () => {}, stopPropagation: () => {}, isDefaultPrevented: () => false,
  }
}

// ids React and the panels make count up across the file's renders: they are renumbered by first appearance in a panel
export function renumber(text: string): string {
  const seen = new Map<string, string>()
  return text.replace(/«[\w]+»|_r_[0-9a-z]+_|:r[0-9a-z]+:/g, (id) => {
    let n = seen.get(id)
    if (!n) seen.set(id, (n = `_id${seen.size}_`))
    return n
  })
}

/** A press on the element with this data-testid, or on the plot at its second series' fourth sample. */
async function press(container: FakeNode, what: string): Promise<void> {
  if (what !== 'plot') {
    const node = [...walk(container)].find((n) => n.attributes['data-testid'] === what && typeof propsOf(n).onClick === 'function')
    if (!node) throw new Error(`nothing to press: ${what}`)
    await act(async () => { propsOf(node).onClick(eventAt(node)) })
    await settle()
    return
  }
  const u = plots[0]
  const over = u.over as unknown as { __on?: Record<string, ((e: unknown) => void)[]> }
  const left = u.valToPos(u.data[0][3] as number, 'x')
  const top = u.valToPos(u.data[1][3] as number, 'y')
  await act(async () => { u.setCursor({ left, top }, true) })
  const at = { clientX: left, clientY: top, ctrlKey: false, metaKey: false, currentTarget: over }
  await act(async () => { for (const type of ['mousedown', 'click']) for (const run of over.__on?.[type] ?? []) run(at) })
  // a click waits for a second one where a double click zooms out
  await act(async () => { await new Promise((done) => setTimeout(done, 500)) })
  await settle()
}

export async function lookOf(panel: Panel, draw: Draw = {}): Promise<string> {
  const Kind = PANEL_BODIES[panel.kind]
  if (!Kind) return `no body for ${panel.kind}\n`
  const container = (document as unknown as { createElement: (t: string) => FakeNode }).createElement('div')
  body().childNodes = []
  plots.length = 0
  canvasLog.length = 0
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } })
  const csvRef: { current: (() => string | null) | null } = { current: null }
  // what the panel's frame does with the answer before the body draws it: expressions and transformations
  const result = transformResult(resultOf(panel, draw.data), panel.transforms, panel.kind, panel.queries).result
  const props = { panel, title: 'Panel', result, fromMs: FROM_MS, toMs: TO_MS, nowMs: TO_MS, timezone: 'utc', active: true, live: false, cluster: 'c1', csvRef, onZoom: () => {}, ...(draw.annotations ? { annotations: ANNOTATIONS } : {}), ...(draw.menus ? { rowEnv: { write: (s: string) => s } } : {}) }
  const quiet = { show: () => 0, dismiss: () => {}, clear: () => {} }
  const root = createRoot(container as unknown as Element)
  await act(async () => {
    root.render(createElement(SnackbarContext.Provider, { value: quiet },
      createElement(QueryClientProvider, { client },
        createElement(MemoryRouter, null,
          createElement(I18nextProvider, { i18n }, createElement(Kind, props as never))))))
  })
  await settle()

  const out: string[] = []
  // one whole frame of each chart, whatever the number of times it was drawn on the way there
  canvasLog.length = 0
  await act(async () => { for (const u of plots) u.redraw(true, true) })
  await settle()
  const drawn = [...canvasLog]
  const still = snapshot(container)
  out.push('== dom', ...still)
  if (drawn.length > 0) out.push('== canvas', ...drawn)

  for (const [n, u] of plots.entries()) {
    canvasLog.length = 0
    const before = snapshot(container)
    await act(async () => { u.setCursor({ left: u.bbox.width / 3, top: u.bbox.height / 2 }, true) })
    await settle()
    out.push(`== pointer on chart ${n}`, ...added(before, snapshot(container)))
    await act(async () => { u.setCursor({ left: -10, top: -10 }, true) })
    await settle()
  }

  // one element of each look that answers a pointer (a bar, a slice, a cell, a legend row), and leave it again
  const tried = new Set<string>()
  for (const node of walk(container)) {
    const handlers = propsOf(node)
    const name = POINTER.find((h) => typeof handlers[h] === 'function')
    if (!name) continue
    const key = `${node.nodeName} ${node.attributes['data-testid'] ?? ''} ${name}`
    if (tried.has(key) || tried.size >= 6) continue
    tried.add(key)
    const before = snapshot(container)
    let changed: string[] = []
    // lower and higher where nothing answered at the first place (values at the foot or the head of the axis)
    for (const y of [HEIGHT / 3, HEIGHT - 2, 2]) {
      await act(async () => { handlers[name](eventAt(node, y)) })
      await settle()
      changed = added(before, snapshot(container))
      if (changed.length > 0) break
    }
    if (changed.length > 0) out.push(`== ${name} on ${key}`, ...changed)
    const now = propsOf(node)
    const leave = name.startsWith('onPointer') ? 'onPointerLeave' : name.startsWith('onMouse') ? 'onMouseLeave' : 'onBlur'
    if (typeof now[leave] === 'function') await act(async () => { now[leave](eventAt(node)) })
    await settle()
  }

  if (draw.press) {
    const before = snapshot(container)
    for (const what of [draw.press].flat()) await press(container, what)
    out.push(`== press ${draw.press}`, ...added(before, snapshot(container)))
  }

  const csv = csvRef.current?.() ?? csvOf(result as never)
  out.push('== csv', ...String(csv).split(/\r?\n/))
  await act(async () => { root.unmount() })
  client.clear()
  return renumber(out.join('\n')) + '\n'
}
