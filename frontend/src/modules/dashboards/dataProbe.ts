// The one instant read a data condition of a show rule asks ("show when the data has values", Grafana 13's Data
// condition). The read is the panel's first Prometheus or LogQL metric query at the end of the range, as one instant
// query, so it costs one small read and no range of points. A panel with no such query is not probed and its rule stays
// unknown (the panel shows). The reads share the dashboard's six-at-once limit with the panels', and are capped per view.

import { panelRequests, requestKey, type PanelContext, type PanelRequest, type RequestResult } from './queries'
import type { Panel } from './model'
import { adhocFor } from './adhoc'

/** The most probe reads a dashboard view sends in one refresh; a target past it stays unknown (shown). */
export const PROBE_MAX = 12
/** A row or tab asks whether its first panels have data: at most this many of them. */
export const ROW_PROBE_PANELS = 3

/** Whether the data conditions are read: once the view is ready and on screen, never while the dashboard is being edited. */
export const probesOn = (ready: boolean, editing: boolean, shown: boolean): boolean => ready && !editing && shown

export type ProbeRequest = Extract<PanelRequest, { kind: 'prometheus' | 'logMetric' }>

/** A panel's first number-reading query as one instant read, or null when it has none. */
export function probeOf(panel: Panel, ctx: PanelContext): ProbeRequest | null {
  const first = panelRequests(panel, ctx).find((r): r is ProbeRequest => r.kind === 'prometheus' || r.kind === 'logMetric')
  if (!first) return null
  return { ...first, instant: true, start: first.end, exemplar: undefined } as ProbeRequest
}

export interface ProbeTarget {
  // `panel:<key>` or `row:<index>`
  id: string
  panels: Panel[]
}

export interface ProbePlan {
  // the target's request keys
  byId: Record<string, string[]>
  // each distinct request once, by its key
  requests: Map<string, ProbeRequest>
  // targets past PROBE_MAX that were left unread, or (extendProbes) read in part
  left: number
  // targets with panels not asked (yet, past the limit, or with no number to read): no value among those asked says nothing of them
  partial: Set<string>
  // the reads of a target's panels past its first ones, asked only when those hold no value (extendProbes)
  rest: Record<string, ProbeRequest[]>
  // targets with a panel that reads something no probe can ask (logs, traces)
  unasked: Set<string>
}

const keyOf = (r: PanelRequest): string => JSON.stringify(requestKey(r))

const hasQueries = (p: Panel): boolean => (p.queries ?? []).some((q) => !q.hide)

/** The reads for the targets' first panels, each distinct request once and at most `max` of them; a target that does not fit is left unread. */
export function planProbes(targets: ProbeTarget[], ctx: PanelContext, max = PROBE_MAX, viewerOff: (p: Panel) => boolean = () => false): ProbePlan {
  const plan: ProbePlan = { byId: {}, requests: new Map(), left: 0, partial: new Set(), rest: {}, unasked: new Set() }
  for (const t of targets) {
    if (t.id in plan.byId) continue
    // a panel the dashboard or the viewer leaves out of the ad hoc filters is probed without them, as it is read
    const probes = t.panels.map((p) => ({ panel: p, read: probeOf(p, { ...ctx, adhoc: adhocFor(p, ctx.adhoc, viewerOff(p)) }) }))
    const reqs = probes.slice(0, ROW_PROBE_PANELS).flatMap((p) => (p.read ? [p.read] : []))
    const fresh = new Set(reqs.map(keyOf).filter((k) => !plan.requests.has(k)))
    if (plan.requests.size + fresh.size > max) {
      plan.left++
      continue
    }
    plan.byId[t.id] = reqs.map(keyOf)
    for (const r of reqs) plan.requests.set(keyOf(r), r)
    if (probes.some((p) => !p.read && hasQueries(p.panel))) plan.unasked.add(t.id)
    const rest = probes.slice(ROW_PROBE_PANELS).flatMap((p) => (p.read ? [p.read] : []))
    if (rest.length > 0) plan.rest[t.id] = rest
    if (rest.length > 0 || plan.unasked.has(t.id)) plan.partial.add(t.id)
  }
  return plan
}

/**
 * The plan with the other panels of each target whose first reads all came back empty, within the same limit. What the
 * limit leaves is shared out in the rows' order, never in the order the answers came: a row not answered yet keeps its
 * share, a row with a value gives it back. After the first read that does not fit only the first plan's reads are given, not
 * one another row's share counted, so a row's share only grows and what was sent stays within the limit.
 */
export function extendProbes(plan: ProbePlan, answers: Record<string, boolean | undefined>, max = PROBE_MAX): ProbePlan {
  const out: ProbePlan = { ...plan, byId: { ...plan.byId }, requests: new Map(plan.requests), partial: new Set(plan.partial) }
  const taken = new Set(plan.requests.keys())
  let full = false
  for (const [id, rest] of Object.entries(plan.rest)) {
    const got = plan.byId[id].map((k) => answers[k])
    if (got.includes(true)) continue
    const share = rest.filter((r) => {
      const key = keyOf(r)
      // a read the first plan sends anyway takes no place under the limit
      if (!plan.requests.has(key) && (full || (!taken.has(key) && taken.size >= max))) {
        full = true
        return false
      }
      taken.add(key)
      return true
    })
    if (!got.every((g) => g === false)) continue
    const keys = new Set(plan.byId[id])
    for (const r of share) {
      out.requests.set(keyOf(r), r)
      keys.add(keyOf(r))
    }
    out.byId[id] = [...keys]
    // past the limit the row is not read whole: it stays shown, and is counted among the checks left out
    if (share.length < rest.length) out.left++
    else if (!plan.unasked.has(id)) out.partial.delete(id)
  }
  return out
}

/** The reads of the extended plan that the first one does not hold. */
export const restOf = (whole: ProbePlan, first: ProbePlan): ProbePlan => ({ ...whole, requests: new Map([...whole.requests].filter(([k]) => !first.requests.has(k))) })

/** Whether an answer holds a value: any point that is a number, or an instant text. */
export function hasData(result: RequestResult | undefined): boolean | undefined {
  if (!result || result.unavailable) return undefined
  return result.frames.some((f) => f.values.some((v) => v !== null && Number.isFinite(v)) || !!f.text)
}

/** What a target's reads say: data when any has it, none when all are read and none has, unknown while one is on its way, the target has no read, or panels of it were not asked (partial). */
export function dataOf(keys: string[] | undefined, answers: Record<string, boolean | undefined>, partial = false): boolean | undefined {
  if (!keys || keys.length === 0) return undefined
  const got = keys.map((k) => answers[k])
  if (got.includes(true)) return true
  return got.every((g) => g === false) && !partial ? false : undefined
}
