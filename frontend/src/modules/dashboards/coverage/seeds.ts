import type { Signal, Workload } from './model'

// What a gap's two buttons hand on. The panel button opens the floating chat with a sentence the person reads and may
// change (the same way the starter questions do); it sends nothing and makes nothing. The alert button hands the cell
// to the rule draft (the alert rule feature's entry), which is not in this build: ruleDraftEntry() is null until it is.

export interface GapSeed {
  cluster: string
  workload: Workload
  signal: Signal
}

/** What the alert rule draft is opened with. */
export type RuleDraftEntry = (seed: GapSeed) => void

let entry: RuleDraftEntry | null = null

/** The entry the alert rule draft registers here; null while there is none, which hides "Make an alert". */
export const ruleDraftEntry = (): RuleDraftEntry | null => entry

export function registerRuleDraftEntry(next: RuleDraftEntry | null): void {
  entry = next
}

/** The signals an alert rule can watch (a Prometheus rule reads metrics, not logs). */
export const ALERTABLE: readonly Signal[] = ['requests', 'errors', 'latency', 'saturation', 'dependencies']
