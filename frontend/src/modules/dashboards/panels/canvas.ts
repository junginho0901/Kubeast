// A canvas panel's elements, read from the options as Grafana writes them (options.root.elements): a dashboard imported
// from Grafana draws, and one exported to it keeps them as they were, so nothing is converted either way. Only the
// shapes and texts that need no outside file are drawn: rectangle, ellipse, text and metric-value (a series' value);
// any other element type is counted and left out, never drawn as something else.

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
  strokeWidth: number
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
  // the extent the placements fill, which the drawing scales to the panel
  width: number
  height: number
}

/** The elements of a panel's options (flattened out of nested frames), their extent, and how many were left out. */
export function readCanvas(panel: Panel): CanvasRead {
  const out: CanvasElement[] = []
  let left = 0
  const todo: unknown[] = [optionsOf(panel).root]
  while (todo.length > 0) {
    const frame = rec(todo.shift())
    const els = Array.isArray(frame.elements) ? frame.elements : []
    for (const raw of els) {
      const e = rec(raw)
      const type = str(e.type)
      if (type === 'frame') {
        todo.push(e)
        continue
      }
      if (!(CANVAS_TYPES as readonly string[]).includes(type) || out.length >= CANVAS_MAX) {
        left += 1
        continue
      }
      const place = rec(e.placement)
      const config = rec(e.config)
      const textCfg = rec(config.text)
      out.push({
        type: type as CanvasType,
        name: str(e.name),
        left: num(place.left, 0),
        top: num(place.top, 0),
        width: Math.max(1, num(place.width, 100)),
        height: Math.max(1, num(place.height, 50)),
        text: str(textCfg.fixed),
        field: str(textCfg.field),
        fill: fixedColor(rec(e.background).color),
        stroke: fixedColor(rec(e.border).color),
        textColor: fixedColor(config.color),
        strokeWidth: Math.max(0, num(rec(e.border).width, 0)),
      })
    }
  }
  let width = 0
  let height = 0
  for (const e of out) {
    width = Math.max(width, e.left + e.width)
    height = Math.max(height, e.top + e.height)
  }
  return { elements: out, left, width: Math.max(width, 1), height: Math.max(height, 1) }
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
