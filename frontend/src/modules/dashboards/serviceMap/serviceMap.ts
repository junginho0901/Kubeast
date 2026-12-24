import { graphWindow, nodeGraphOptions, type NodeGraphOptions } from '../panels/listKinds'
import type { Panel } from '../model'

// The Service map screen's choices: a namespace and one of four windows ending now. The window is cut to whole minutes
// (graphWindow), so a screen left open reads once a minute at most and only when asked again.
export const SERVICE_MAP_RANGES = ['15m', '1h', '6h', '24h'] as const
export type ServiceMapRange = typeof SERVICE_MAP_RANGES[number]

const MS: Record<ServiceMapRange, number> = { '15m': 15 * 60_000, '1h': 3_600_000, '6h': 6 * 3_600_000, '24h': 24 * 3_600_000 }

export const rangeOf = (raw: string | null): ServiceMapRange => (SERVICE_MAP_RANGES as readonly string[]).includes(raw ?? '') ? (raw as ServiceMapRange) : '1h'

export function rangeWindow(range: ServiceMapRange, nowMs: number): { start: string; end: string } {
  return graphWindow(nowMs - MS[range], nowMs, nowMs)
}

/** The drawing options of a node graph panel with none set: calls grouped by workload, coloured by failure. */
export function defaultGraphOptions(): NodeGraphOptions {
  return nodeGraphOptions({ options: {} } as unknown as Panel)
}
