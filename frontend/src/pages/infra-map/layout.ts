// Where the Infra Map's objects stand and how big they are. y is up; no three.
import type { InfraMapModel, MapState } from './model'

export type Vec3 = [number, number, number]

export interface MapBox {
  /** centre */
  p: Vec3
  /** width, height, depth */
  s: Vec3
}

/** A flat area on a layer's floor, centred on x and z. */
export interface MapPlate {
  kind: 'zone' | 'unscheduled' | 'namespace' | 'entries'
  /** the zone or namespace; "" is the nodes with no zone */
  name: string
  x: number
  y: number
  z: number
  w: number
  d: number
}

export interface InfraMapLayout {
  /** each list is in the model's order; a pod that is only counted has no box */
  nodes: MapBox[]
  pods: Array<MapBox | null>
  services: MapBox[]
  entries: MapBox[]
  plates: MapPlate[]
  /** pods are stacked per × per to a layer, the same on every node */
  per: number
  /** unscheduled pods past the plate, the least severe ones */
  unscheduledHidden: number
  width: number
  depth: number
  height: number
}

const TOWER = 3.4
const PITCH = 5.2
const GAP = 0.1
/** how much wider a pod with a problem is drawn */
const GROW = 0.35
const ZONE_GAP = 1.6
const LABEL_DEPTH = 2.4
const SERVICE_PITCH = 3
const SERVICE_CUBE = SERVICE_PITCH * 0.44
const SERVICE_ZONE_GAP = 1.1
const ENTRY: Vec3 = [3.6, 0.8, 1.9]
const ENTRY_PITCH_X = 4.4
const ENTRY_PITCH_Z = 3
const MIN_WIDTH = 20
/** the layers a tower of unscheduled pods may always have */
const LONE_LAYERS = 14
/** the most columns of the Not scheduled plate; pods past them are counted, not drawn */
const WAITING_COLUMNS = 3

const STACK_ORDER: Record<MapState, number> = { ok: 0, unknown: 1, warn: 2, error: 3 }

interface Slot {
  pod: number
  layer: number
  cell: number
}

export function layoutInfraMap(model: InfraMapModel): InfraMapLayout {
  const most = model.nodes.reduce((m, n) => Math.max(m, n.pods.length), 0)
  const per = Math.max(1, Math.ceil(Math.sqrt(most / 14)))
  const cells = per * per
  const cell = (TOWER + GROW) / per
  const height = per === 1 ? 0.4 : 0.5
  const layerY = (layer: number) => 0.5 + layer * (height + GAP) + height / 2

  // ok at the bottom, problems on top, each state from a new layer so that a problem stands above every pod it shares a tower with
  const stack = (members: number[]): Slot[] => {
    const sorted = [...members].sort((a, b) => STACK_ORDER[model.pods[a].state] - STACK_ORDER[model.pods[b].state] || a - b)
    let at = 0
    return sorted.map((pod, i) => {
      if (i > 0 && model.pods[pod].state !== model.pods[sorted[i - 1]].state) at = Math.ceil(at / cells) * cells
      const slot = { pod, layer: Math.floor(at / cells), cell: at % cells }
      at++
      return slot
    })
  }

  const pods: Array<MapBox | null> = new Array(model.pods.length).fill(null)
  let top = 0
  const place = (slots: Slot[], x: number, z: number, from = 0) => {
    for (const { pod, layer, cell: c } of slots) {
      const side = model.pods[pod].state === 'ok' ? cell - GAP - GROW / per : cell - GAP
      const y = layerY(layer - from)
      pods[pod] = {
        p: [x + ((c % per) - (per - 1) / 2) * cell, y, z + (Math.floor(c / per) - (per - 1) / 2) * cell],
        s: [side, height, side],
      }
      top = Math.max(top, y + height / 2)
    }
  }

  const zones = [...new Set(model.nodes.map((n) => n.zone))].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a < b ? -1 : 1))
  const inZone = zones.map((zone) => model.nodes.flatMap((n, i) => (n.zone === zone ? [i] : [])))
  const largest = Math.max(0, ...inZone.map((z) => z.length))
  const cols = Math.max(2, Math.round(Math.sqrt(largest * 0.87)))
  const rows = Math.max(1, Math.ceil(largest / cols))
  const zoneWidth = cols * PITCH + 1.2
  const depth = rows * PITCH + LABEL_DEPTH * 2

  const stacks = model.nodes.map((n) => stack(n.pods))
  const tallest = Math.max(0, ...stacks.map((s) => (s.length ? s[s.length - 1].layer + 1 : 0)))

  // Unscheduled pods: towers as high as the tallest node's and at least LONE_LAYERS, a few columns of them. The lowest layers, the least
  // severe, are left out of what does not fit.
  const stacked = stack(model.pods.flatMap((p, i) => (p.node ? [] : [i])))
  const layers = Math.max(tallest, LONE_LAYERS)
  const towerRows = Math.max(1, Math.floor((depth - LABEL_DEPTH) / PITCH))
  const dropped = stacked.length ? Math.max(0, stacked[stacked.length - 1].layer + 1 - layers * towerRows * WAITING_COLUMNS) : 0
  const waiting = stacked.filter((s) => s.layer >= dropped)
  const towers = waiting.length ? Math.floor((waiting[waiting.length - 1].layer - dropped) / layers) + 1 : 0
  const waitingWidth = towers ? Math.ceil(towers / towerRows) * PITCH + 1.2 : 0

  const areas = zones.length + (towers ? 1 : 0)
  const nodesWidth = zones.length * zoneWidth + waitingWidth + Math.max(0, areas - 1) * ZONE_GAP
  const width = Math.max(MIN_WIDTH, nodesWidth)
  const plates: MapPlate[] = []
  const nodes: MapBox[] = new Array(model.nodes.length)

  let left = -nodesWidth / 2
  zones.forEach((zone, z) => {
    const cx = left + zoneWidth / 2
    plates.push({ kind: 'zone', name: zone, x: cx, y: 0, z: 0, w: zoneWidth, d: depth })
    inZone[z].forEach((n, i) => {
      const x = cx + ((i % cols) - (cols - 1) / 2) * PITCH
      const nz = (Math.floor(i / cols) - (rows - 1) / 2) * PITCH - LABEL_DEPTH / 2
      nodes[n] = { p: [x, 0.2, nz], s: [TOWER + 0.5, 0.4, TOWER + 0.5] }
      place(stacks[n], x, nz)
    })
    left += zoneWidth + ZONE_GAP
  })
  if (towers) {
    plates.push({ kind: 'unscheduled', name: '', x: left + waitingWidth / 2, y: 0, z: 0, w: waitingWidth, d: depth })
    for (let t = 0; t < towers; t++) {
      const x = left + 0.6 + (Math.floor(t / towerRows) + 0.5) * PITCH
      const z = ((t % towerRows) - (towerRows - 1) / 2) * PITCH - LABEL_DEPTH / 2
      place(waiting.filter((s) => Math.floor((s.layer - dropped) / layers) === t), x, z, dropped + t * layers)
    }
  }

  // Services: a zone per namespace, wrapped into rows as wide as the node layer.
  const byNamespace = new Map<string, number[]>()
  model.services.forEach((s, i) => {
    const list = byNamespace.get(s.namespace)
    if (list) list.push(i)
    else byNamespace.set(s.namespace, [i])
  })
  const fit = Math.max(1, Math.floor((width - ZONE_GAP) / SERVICE_PITCH))
  const shelves: Array<{ zones: Array<{ name: string; members: number[]; cols: number; w: number }>; w: number; d: number }> = []
  for (const [name, members] of byNamespace) {
    const c = Math.min(fit, Math.ceil(Math.sqrt(members.length * 2)))
    const w = c * SERVICE_PITCH + ZONE_GAP
    const d = Math.ceil(members.length / c) * SERVICE_PITCH + LABEL_DEPTH
    let shelf = shelves[shelves.length - 1]
    if (!shelf || shelf.w + SERVICE_ZONE_GAP + w > width) shelves.push((shelf = { zones: [], w: -SERVICE_ZONE_GAP, d: 0 }))
    shelf.zones.push({ name, members, cols: c, w })
    shelf.w += SERVICE_ZONE_GAP + w
    shelf.d = Math.max(shelf.d, d)
  }
  const servicesDepth = shelves.reduce((sum, s) => sum + s.d + SERVICE_ZONE_GAP, -SERVICE_ZONE_GAP)
  const serviceY = top + depth * 0.5 + 1.5
  const services: MapBox[] = new Array(model.services.length)
  let back = -Math.max(0, servicesDepth) / 2
  for (const shelf of shelves) {
    let x = -shelf.w / 2
    for (const zone of shelf.zones) {
      plates.push({ kind: 'namespace', name: zone.name, x: x + zone.w / 2, y: serviceY, z: back + shelf.d / 2, w: zone.w, d: shelf.d })
      zone.members.forEach((s, i) => {
        services[s] = {
          p: [
            x + ZONE_GAP / 2 + ((i % zone.cols) + 0.5) * SERVICE_PITCH,
            serviceY + SERVICE_CUBE / 2 + 0.05,
            back + (Math.floor(i / zone.cols) + 0.5) * SERVICE_PITCH,
          ],
          s: [SERVICE_CUBE, SERVICE_CUBE, SERVICE_CUBE],
        }
      })
      x += zone.w + SERVICE_ZONE_GAP
    }
    back += shelf.d + SERVICE_ZONE_GAP
  }

  // Ingresses and HTTPRoutes: over the middle of the Services they reach, in as many lines as the width needs.
  const entryY = serviceY + Math.max(0, servicesDepth) * 0.42 + Math.max(4.5, width * 0.12)
  const entries: MapBox[] = new Array(model.entries.length)
  const wanted = model.entries
    .map((e, i) => ({ i, x: e.services.length ? e.services.reduce((sum, s) => sum + services[s].p[0], 0) / e.services.length : 0 }))
    .sort((a, b) => a.x - b.x || a.i - b.i)
  const room = Math.floor(width / ENTRY_PITCH_X)
  const lines = Math.ceil(wanted.length / room)
  for (let line = 0; line < lines; line++) {
    const row = wanted.filter((_, k) => k % lines === line)
    let from = -width / 2 + ENTRY_PITCH_X / 2
    for (const e of row) {
      e.x = Math.max(e.x, from)
      from = e.x + ENTRY_PITCH_X
    }
    let to = width / 2 - ENTRY_PITCH_X / 2
    for (let k = row.length - 1; k >= 0; k--) {
      row[k].x = Math.min(row[k].x, to)
      to = row[k].x - ENTRY_PITCH_X
    }
    const z = (line - (lines - 1) / 2) * ENTRY_PITCH_Z
    for (const e of row) entries[e.i] = { p: [e.x, entryY + ENTRY[1] / 2 + 0.05, z], s: [...ENTRY] }
  }
  if (lines) plates.push({ kind: 'entries', name: '', x: 0, y: entryY, z: 0, w: width, d: lines * ENTRY_PITCH_Z + 1 })

  const height3d = lines ? entryY + ENTRY[1] : services.length ? serviceY + SERVICE_CUBE : Math.max(top, 0.4)
  return {
    nodes,
    pods,
    services,
    entries,
    plates,
    per,
    unscheduledHidden: stacked.length - waiting.length,
    width,
    depth: Math.max(depth, servicesDepth, lines * ENTRY_PITCH_Z + 1),
    height: height3d,
  }
}
