/** A flame chart as /api/v1/obs/profiles/flamechart gives it: a bar is [lane, depth, start in ns from `from`, length in ns, name's index];
 *  from and until are Unix milliseconds. */
export interface FlameChartAnswer {
  type: string
  units: string
  from: number
  until: number
  lanes: { labels: Record<string, string> }[]
  names: string[]
  bars: [number, number, number, number, number][]
  truncated: boolean
  barsCut: number
  lanesCut: number
  namespaceUnknown?: boolean
  /** the store itself cut samples away */
  trimmed?: boolean
  /** the bars left out because their times are outside the range */
  barsOutside?: number
  /** set where each lane's time is added up in steps of this length from `from`: a bar starts inside its step, not when it ran */
  stepMs?: number
  /** the deepest levels left out of an answer in steps */
  levelsCut?: number
}

/** The longest range the server reads a flame chart over. */
export const FLAME_CHART_MAX_MS = 15 * 60_000

/** The step a bar of an answer in steps starts in, in Unix milliseconds; the last one ends with the range. */
export function flameChartStep(a: FlameChartAnswer, startNs: number): { fromMs: number; toMs: number } {
  const step = a.stepMs ?? 0
  const fromMs = a.from + Math.floor(startNs / (step * 1e6)) * step
  return { fromMs, toMs: Math.min(a.until, fromMs + step) }
}

export type FlameChartBlock = 'type' | 'range' | 'pod'

/** Why a flame chart cannot be read with these choices, as the server would refuse them; null when it can. */
export function flameChartBlock(type: string, fromMs: number, toMs: number, pod: string): FlameChartBlock | null {
  const parts = type.split(':')
  // a count of samples with a period in time is answered multiplied by it (Parca Agent's CPU type)
  const time = parts[2] === 'nanoseconds' || (parts[1] === 'samples' && parts[2] === 'count' && parts[4] === 'nanoseconds')
  if (!time || parts[5] !== 'delta') return 'type'
  if (toMs - fromMs > FLAME_CHART_MAX_MS) return 'range'
  return pod.trim() ? null : 'pod'
}

/** Whether a failed read says the range holds more than a flame chart can draw. */
export function flameChartTooLarge(reason: string): boolean {
  return reason.includes('answer too large')
}

/** Which of the server's words for an answer it could not draw a failed read says; null for another failure. */
export function flameChartFault(reason: string): 'NoRows' | 'Time' | 'Unit' | 'SameTime' | null {
  if (reason.includes('cannot make a flame chart')) return 'SameTime'
  if (reason.includes('sent no flame chart rows')) return 'NoRows'
  if (reason.includes("row's time is outside the range")) return 'Time'
  return reason.includes('amounts are not in nanoseconds') ? 'Unit' : null
}

export interface FlameChartLane {
  name: string
  depths: number
  bars: { depth: number; start: number; length: number; name: string }[]
}

/** The answer's bars gathered by lane; a lane is named by the labels its samples share. */
export function flameChartLanes(a: FlameChartAnswer): FlameChartLane[] {
  const lanes: FlameChartLane[] = a.lanes.map((l) => ({ name: Object.entries(l.labels).sort(([x], [y]) => x.localeCompare(y)).map(([k, v]) => `${k}=${v}`).join(' · '), depths: 0, bars: [] }))
  for (const [lane, depth, start, length, name] of a.bars) {
    const l = lanes[lane]
    if (!l) continue
    l.depths = Math.max(l.depths, depth + 1)
    l.bars.push({ depth, start, length, name: a.names[name] ?? '' })
  }
  return lanes
}
