// Which names are written over the canvas: by priority, none on top of another.
import type { InfraMapLayout, Vec3 } from './layout'
import type { InfraMapModel } from './model'
import type { Found } from './view'

export interface Label {
  key: string
  text: string
  /** the point the label stands over, in canvas pixels */
  x: number
  y: number
  /** smaller is written first */
  priority: number
  tone: 'plain' | 'layer' | 'warn' | 'error'
}

export const MAX_LABELS = 70
const HEIGHT = 20
const width = (text: string) => Math.min(text.length * 7 + 12, 220)

export function placeLabels(labels: Label[], canvas: { width: number; height: number }): Label[] {
  const placed: Array<{ l: number; r: number; t: number; b: number }> = []
  const out: Label[] = []
  for (const label of [...labels].sort((a, b) => a.priority - b.priority)) {
    if (out.length >= MAX_LABELS) break
    const half = width(label.text) / 2
    const box = { l: label.x - half, r: label.x + half, t: label.y - HEIGHT, b: label.y }
    if (box.l < 0 || box.r > canvas.width || box.t < 0 || box.b > canvas.height) continue
    if (placed.some((p) => box.l < p.r && box.r > p.l && box.t < p.b && box.b > p.t)) continue
    placed.push(box)
    out.push(label)
  }
  return out
}

/** what a state is written as before a name, so that it does not rest on a border's colour */
const MARK = { error: '✕ ', warn: '▲ ', ok: '', unknown: '' } as const

export interface LabelData {
  model: InfraMapModel
  layout: InfraMapLayout
  shown: { services: boolean; entries: boolean }
}

export interface LayerNames {
  entries: string
  services: string
  nodes: string
  unscheduled: string
  noZone: string
  nodeNotRead: string
}

/** Every name that could be written, before placeLabels; `project` gives a point of the map its place on the canvas. */
export function labelsOf(project: (p: Vec3) => { x: number; y: number } | null, data: LabelData, names: LayerNames, selected: Found | null, hover: Found | null): Label[] {
  const out: Label[] = []
  const add = (key: string, text: string, p: Vec3, priority: number, tone: Label['tone']) => {
    const at = project(p)
    if (at) out.push({ key, text, x: at.x, y: at.y, priority, tone })
  }
  const { model, layout, shown } = data
  const is = (found: Found | null, kind: Found['kind'], i: number) => found?.kind === kind && found.index === i
  for (const kind of ['nodes', 'pods', 'services', 'entries'] as const) {
    if ((kind === 'services' && !shown.services) || (kind === 'entries' && !shown.entries)) continue
    model[kind].forEach((object, i) => {
      const box = layout[kind][i]
      if (!box) return
      const problem = object.state === 'error' || object.state === 'warn'
      const priority = is(hover, kind, i) ? 0 : is(selected, kind, i) ? 1 : problem ? 2 : kind === 'entries' ? 4 : kind === 'services' ? 5 : 6
      // a healthy pod has a name only under the pointer or selected
      if (kind === 'pods' && priority > 2) return
      const notRead = kind === 'nodes' && object.state === 'unknown' ? ` (${names.nodeNotRead})` : ''
      add(object.id, `${MARK[object.state]}${object.name}${notRead}`, [box.p[0], box.p[1] + box.s[1] / 2, box.p[2]], priority, object.state === 'error' ? 'error' : object.state === 'warn' ? 'warn' : 'plain')
    })
  }
  for (const plate of layout.plates) {
    if (plate.kind === 'entries' || (plate.kind === 'namespace' && !shown.services)) continue
    const text = plate.kind === 'unscheduled' ? (layout.unscheduledHidden ? `${names.unscheduled} (+${layout.unscheduledHidden})` : names.unscheduled) : plate.name || names.noZone
    add(`plate:${plate.kind}:${plate.name}`, text, [plate.x, plate.y, plate.z + plate.d / 2], 3, 'layer')
  }
  const side = (key: string, text: string, y: number) => add(key, text, [-layout.width / 2 - 2, y, 0], 1.5, 'layer')
  if (shown.entries && layout.entries.length) side('layer:entries', names.entries, layout.entries[0].p[1])
  if (shown.services && layout.services.length) side('layer:services', names.services, layout.services[0].p[1])
  if (layout.nodes.length || layout.pods.length) side('layer:nodes', names.nodes, 1)
  return out
}
