// What a selection lights up and which lines are drawn. No React, no three.
import type { InfraMapModel } from './model'

/** Pod lines past this are not drawn; the side panel says so. */
export const MAX_POD_LINES = 140
export const MAX_ENTRY_LINES = 300

export interface Related {
  pods: Set<number>
  nodes: Set<number>
  services: Set<number>
  entries: Set<number>
}

export type Kind = keyof Related

export interface Found {
  kind: Kind
  index: number
}

export function findSelected(model: InfraMapModel, id: string): Found | null {
  if (!id) return null
  for (const kind of ['nodes', 'services', 'entries', 'pods'] as const) {
    const index = model[kind].findIndex((o) => o.id === id)
    if (index >= 0) return { kind, index }
  }
  return null
}

export function relatedTo(model: InfraMapModel, found: Found): Related {
  const out: Related = { pods: new Set(), nodes: new Set(), services: new Set(), entries: new Set() }
  const nodeAt = new Map(model.nodes.map((n, i) => [n.name, i]))
  const addPod = (i: number) => {
    out.pods.add(i)
    const node = nodeAt.get(model.pods[i].node)
    if (node !== undefined) out.nodes.add(node)
  }
  const addService = (s: number) => {
    out.services.add(s)
    for (const e of model.services[s].entries) out.entries.add(e)
  }
  const { kind, index } = found
  if (kind === 'pods') {
    addPod(index)
    model.pods[index].services.forEach(addService)
  } else if (kind === 'nodes') {
    out.nodes.add(index)
    for (const i of model.nodes[index].pods) {
      addPod(i)
      model.pods[i].services.forEach(addService)
    }
  } else if (kind === 'services') {
    addService(index)
    model.services[index].pods.forEach(addPod)
  } else {
    out.entries.add(index)
    for (const s of model.entries[index].services) {
      out.services.add(s)
      model.services[s].pods.forEach(addPod)
    }
  }
  return out
}

export interface Line {
  from: Found
  to: Found
}

export interface Lines {
  lines: Line[]
  /** pod lines of the selection that are not drawn */
  podLinesLeft: number
  /** Ingress and HTTPRoute lines that are not drawn */
  entryLinesLeft: number
}

export function linesOf(model: InfraMapModel, related: Related | null, shown: { services: boolean; entries: boolean }): Lines {
  const lines: Line[] = []
  let podLinesLeft = 0
  let entryLinesLeft = 0
  if (shown.services && shown.entries) {
    let count = 0
    for (let e = 0; e < model.entries.length; e++) {
      for (const s of model.entries[e].services) {
        if (related && !(related.entries.has(e) && related.services.has(s))) continue
        if (count++ >= MAX_ENTRY_LINES) entryLinesLeft++
        else lines.push({ from: { kind: 'entries', index: e }, to: { kind: 'services', index: s } })
      }
    }
  }
  if (related && shown.services) {
    let count = 0
    for (const s of related.services) {
      for (const p of model.services[s].pods) {
        if (!related.pods.has(p)) continue
        if (count < MAX_POD_LINES) lines.push({ from: { kind: 'services', index: s }, to: { kind: 'pods', index: p } })
        else podLinesLeft++
        count++
      }
    }
  }
  return { lines, podLinesLeft, entryLinesLeft }
}
