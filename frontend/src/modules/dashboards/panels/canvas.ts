// A canvas panel's elements, read from the options as Grafana writes them (options.root.elements): a dashboard imported
// from Grafana draws, and one exported to it keeps them as they were, so nothing is converted either way. Only the
// shapes and texts that need no outside file are drawn: rectangle, ellipse, text and metric-value (a series' value);
// any other element type is counted and left out, never drawn as something else. A connection is a straight line between
// two elements' centres: its anchor points, its direction and an element's constraint are not read, as the form they are
// saved in is not confirmed.

import type { Panel } from '../model'
import { optionsOf } from './common'

export const CANVAS_TYPES = ['rectangle', 'ellipse', 'text', 'metric-value'] as const
export type CanvasType = typeof CANVAS_TYPES[number]

/** The most elements drawn. */
export const CANVAS_MAX = 300

export interface CanvasElement {
  type: CanvasType
  name: string
  left: number
  top: number
  width: number
  height: number
  // fixed text of a text element, or the series a metric-value reads
  text: string
  field: string
  // Grafana colours as written, turned into tokens by the panel
  fill?: string
  stroke?: string
  textColor?: string
  // the series whose value colours the background, border or words (color.field), which stands before the fixed colour
  fillField: string
  strokeField: string
  textField: string
  strokeWidth: number
  radius: number
  rotation: number
  textSize?: number
  align?: 'left' | 'right'
  valign?: 'top' | 'bottom'
}

export interface CanvasLink {
  // places in `elements`
  from: number
  to: number
  color?: string
  width: number
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const fixedColor = (v: unknown): string | undefined => {
  const f = str(rec(v).fixed)
  return f === '' ? undefined : f
}

export interface CanvasRead {
  elements: CanvasElement[]
  // elements of a type that is not drawn, or past CANVAS_MAX
  left: number
  links: CanvasLink[]
  // connections with an end that is not drawn
  linksLeft: number
  panZoom: boolean
  // the extent the placements fill, which the drawing scales to the panel
  width: number
  height: number
}

/** The elements of a panel's options (flattened out of nested frames), their extent, and how many were left out. */
export function readCanvas(panel: Panel): CanvasRead {
  const out: CanvasElement[] = []
  // `from` is -1 where the element that holds the connection is not drawn
  const wires: { from: number; raw: Record<string, unknown> }[] = []
  let left = 0
  const todo: unknown[] = [optionsOf(panel).root]
  while (todo.length > 0) {
    const frame = rec(todo.shift())
    const els = Array.isArray(frame.elements) ? frame.elements : []
    for (const raw of els) {
      const e = rec(raw)
      const type = str(e.type)
      const drawn = (CANVAS_TYPES as readonly string[]).includes(type) && out.length < CANVAS_MAX
      for (const c of Array.isArray(e.connections) ? e.connections : []) wires.push({ from: drawn ? out.length : -1, raw: rec(c) })
      if (type === 'frame') {
        todo.push(e)
        continue
      }
      if (!drawn) {
        left += 1
        continue
      }
      const place = rec(e.placement)
      const config = rec(e.config)
      const textCfg = rec(config.text)
      const background = rec(rec(e.background).color)
      const border = rec(e.border)
      const size = num(config.size, 0)
      const align = str(config.align)
      const valign = str(config.valign)
      out.push({
        type: type as CanvasType,
        name: str(e.name),
        left: num(place.left, 0),
        top: num(place.top, 0),
        width: Math.max(1, num(place.width, 100)),
        height: Math.max(1, num(place.height, 50)),
        text: str(textCfg.fixed),
        field: str(textCfg.field),
        fill: fixedColor(background),
        stroke: fixedColor(border.color),
        textColor: fixedColor(config.color),
        fillField: str(background.field),
        strokeField: str(rec(border.color).field),
        textField: str(rec(config.color).field),
        strokeWidth: Math.max(0, num(border.width, 0)),
        radius: Math.max(0, num(border.radius, 0)),
        rotation: num(place.rotation, 0),
        ...(size > 0 ? { textSize: size } : {}),
        ...(align === 'left' || align === 'right' ? { align } : {}),
        ...(valign === 'top' || valign === 'bottom' ? { valign } : {}),
      })
    }
  }
  let width = 0
  let height = 0
  for (const e of out) {
    width = Math.max(width, e.left + e.width)
    height = Math.max(height, e.top + e.height)
  }
  const links: CanvasLink[] = []
  let linksLeft = 0
  for (const { from, raw } of wires) {
    const name = str(raw.targetName)
    const to = name === '' ? -1 : out.findIndex((e) => e.name === name)
    if (from < 0 || to < 0 || links.length >= CANVAS_MAX) {
      linksLeft += 1
      continue
    }
    const color = fixedColor(raw.color)
    const size = typeof raw.size === 'number' ? raw.size : num(rec(raw.size).fixed, 2)
    links.push({ from, to, ...(color ? { color } : {}), width: Math.min(20, Math.max(1, size)) })
  }
  return { elements: out, left, links, linksLeft, panZoom: optionsOf(panel).panZoom === true, width: Math.max(width, 1), height: Math.max(height, 1) }
}

/** A connection's two ends in the canvas's units: the two elements' centres. */
export function linkEnds(link: CanvasLink, elements: CanvasElement[]): { x1: number; y1: number; x2: number; y2: number } {
  const from = elements[link.from]
  const to = elements[link.to]
  return { x1: from.left + from.width / 2, y1: from.top + from.height / 2, x2: to.left + to.width / 2, y2: to.top + to.height / 2 }
}

export interface CanvasView { zoom: number; x: number; y: number }
export const CANVAS_ZOOM_MAX = 8

/** The view after a zoom step about the middle of what is shown: 1 (the whole canvas) to CANVAS_ZOOM_MAX. */
export function zoomCanvas(view: CanvasView, dir: 'in' | 'out', width: number, height: number): CanvasView {
  const zoom = Math.min(CANVAS_ZOOM_MAX, Math.max(1, dir === 'in' ? view.zoom * 1.5 : view.zoom / 1.5))
  const mid = { x: view.x + width / view.zoom / 2, y: view.y + height / view.zoom / 2 }
  return zoom === 1 ? { zoom: 1, x: 0, y: 0 } : { zoom, x: mid.x - width / zoom / 2, y: mid.y - height / zoom / 2 }
}

/** Whether an element shows a tooltip: it has a menu to open, or it reads a series. */
export const hasTip = (listed: boolean | undefined, e: { field: string }): boolean => listed === true || e.field !== ''

/** Where a data link leads, short enough for a tooltip: an outside address by its host, a console address by its path (no query, which can hold values). */
export function linkPreview(link: { target: { kind: 'console'; path: string; cluster: string } | { kind: 'external'; href: string } }): string {
  if (link.target.kind === 'console') return link.target.path.split('?')[0]
  try {
    return new URL(link.target.href).host
  } catch {
    return ''
  }
}

/** An element's text size: half its height up to 28px, and no wider than the element (a character taken as 0.6em), never under 8px. */
export const labelPx = (label: string, width: number, height: number): number => Math.max(8, Math.floor(Math.min(height * 0.5, 28, (width - 8) / (Math.max(1, label.length) * 0.6))))
