// Flow filter chips of the Resource Graph's traffic view. A chip narrows the lines already read (no new read):
//   ns/name   an end named so (kind not needed)      ns/      every end in that namespace
//   10.0.0.1  text found in the end outside the pods (an IP or a DNS name)
//   label:k=v an end whose graph box carries that label
// A leading "!" negates the chip, and "from:" or "to:" (after the "!") limits it to one end of the line; with none
// the chip looks at either end. All chips must hold: positive ones match the line, negative ones match neither end.

import type { ResourceGraphNode, TrafficEnd, TrafficLine } from '@/services/api'
import { anchorOf } from './traffic'

export type FlowSide = 'from' | 'to' | 'either'

export interface FlowChip {
  text: string
  negate: boolean
  side: FlowSide
  kind: 'name' | 'namespace' | 'outside' | 'label'
  namespace?: string
  name?: string
  outside?: string
  label?: { key: string; value: string }
}

export function parseChip(raw: string): FlowChip | null {
  let rest = raw.trim()
  if (!rest) return null
  const text = rest
  const negate = rest.startsWith('!')
  if (negate) rest = rest.slice(1).trim()
  let side: FlowSide = 'either'
  if (rest.startsWith('from:')) { side = 'from'; rest = rest.slice(5).trim() } else if (rest.startsWith('to:')) { side = 'to'; rest = rest.slice(3).trim() }
  if (!rest) return null
  if (rest.startsWith('label:')) {
    const pair = rest.slice(6)
    const eq = pair.indexOf('=')
    const key = (eq < 0 ? pair : pair.slice(0, eq)).trim()
    if (!key) return null
    return { text, negate, side, kind: 'label', label: { key, value: eq < 0 ? '' : pair.slice(eq + 1).trim() } }
  }
  const slash = rest.indexOf('/')
  if (slash >= 0) {
    const namespace = rest.slice(0, slash).trim()
    const name = rest.slice(slash + 1).trim()
    if (!namespace) return null
    return name ? { text, negate, side, kind: 'name', namespace, name } : { text, negate, side, kind: 'namespace', namespace }
  }
  return { text, negate, side, kind: 'outside', outside: rest.toLowerCase() }
}

export function parseChips(raw: readonly string[]): FlowChip[] {
  const out: FlowChip[] = []
  for (const r of raw) {
    const c = parseChip(r)
    if (c && !out.some((o) => o.text === c.text)) out.push(c)
  }
  return out
}

// endLookup finds the graph box an end stands for (the node, or the group holding a pod), as the lines are drawn.
export function endLookup(nodes: readonly ResourceGraphNode[]): (e: TrafficEnd) => ResourceGraphNode | undefined {
  const shown = new Map(nodes.map((n) => [n.id, n]))
  const inGroup = new Map<string, string>()
  for (const n of nodes) if (n.group) for (const m of n.members ?? []) inGroup.set(`${n.kind}/${n.namespace}/${m}`, n.id)
  return (e) => shown.get(anchorOf(e, shown, inGroup).id)
}

function endMatches(c: FlowChip, e: TrafficEnd, nodeOf: (e: TrafficEnd) => ResourceGraphNode | undefined): boolean {
  switch (c.kind) {
    case 'namespace': return e.namespace === c.namespace
    case 'name': return e.namespace === c.namespace && e.name === c.name
    case 'outside': return !!e.outside && e.outside.toLowerCase().includes(c.outside!)
    case 'label': {
      const v = nodeOf(e)?.labels?.[c.label!.key]
      return v !== undefined && (c.label!.value === '' || v === c.label!.value)
    }
  }
}

function lineMatches(c: FlowChip, l: TrafficLine, nodeOf: (e: TrafficEnd) => ResourceGraphNode | undefined): boolean {
  const from = c.side !== 'to' && endMatches(c, l.from, nodeOf)
  const to = c.side !== 'from' && endMatches(c, l.to, nodeOf)
  return from || to
}

// filterLines keeps the lines every chip lets through; with no chip it returns the same array.
export function filterLines(lines: TrafficLine[], chips: readonly FlowChip[], nodes: readonly ResourceGraphNode[]): TrafficLine[] {
  if (chips.length === 0) return lines
  const nodeOf = endLookup(nodes)
  return lines.filter((l) => chips.every((c) => lineMatches(c, l, nodeOf) !== c.negate))
}

// What the floating chat is told of the chips: nothing with none, so its context is the bytes it was.
export function flowFilterContext(chips: readonly FlowChip[]): { flow_filters?: string[] } {
  return chips.length > 0 ? { flow_filters: chips.map((c) => c.text) } : {}
}
