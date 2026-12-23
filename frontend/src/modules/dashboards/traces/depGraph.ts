// The deep dependency view drawn as a graph: the calls of the traces in hand in the shape the node graph's layout takes,
// and how close the boxes stand. Nothing is read.

import type { CallsAnswer } from '../panels/consoleReads'
import { endId, GAP_X, GAP_Y, NODE_H, NODE_W, type GraphLayout } from '../panels/nodeGraph'
import type { DepEdge } from './deepDeps'

export const DENSITIES = ['compact', 'normal', 'wide'] as const
export type Density = (typeof DENSITIES)[number]

const GAPS: Record<Density, { x: number; y: number }> = {
  compact: { x: 30, y: 6 },
  normal: { x: GAP_X, y: GAP_Y },
  wide: { x: 130, y: 40 },
}

/** `failed`: the services with a failed span, drawn as not healthy. */
export function depCalls(edges: DepEdge[], failed: readonly string[] = []): CallsAnswer {
  return {
    available: true, sources: [], paths: [], edges_total: edges.length,
    suspects: failed.map((s) => ({ id: endId({ service: s }), signals: [] })),
    edges: edges.map((e) => ({ from: { service: e.from }, to: { service: e.to }, sources: [], requests: e.calls, errors: e.errors, error_ratio: e.errors / e.calls })),
  }
}

/** The layout's places moved to the chosen gaps; which box is in which layer and row stays. Every box of a call graph is joined, so none is drawn apart. */
export function spaced(layout: GraphLayout, density: Density): GraphLayout {
  const gap = GAPS[density]
  const x = (v: number) => (v / (NODE_W + GAP_X)) * (NODE_W + gap.x)
  const y = (v: number) => (v / (NODE_H + GAP_Y)) * (NODE_H + gap.y)
  const nodes = layout.nodes.map((n) => ({ ...n, x: x(n.x), y: y(n.y) }))
  return {
    ...layout,
    nodes,
    width: Math.max(NODE_W, ...nodes.map((n) => n.x + NODE_W)),
    height: Math.max(NODE_H, ...nodes.map((n) => n.y + NODE_H)),
  }
}
