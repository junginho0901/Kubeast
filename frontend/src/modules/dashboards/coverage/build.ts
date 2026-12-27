import { looksAt, signalsOf } from './classify'
import { SIGNALS, type Cell, type PanelFacts, type PanelHit, type Row, type RuleFacts, type RuleHit, type Signal, type SignalColumns, type Via, type Workload } from './model'

// The workloads x signals table: for each cell, the panels of the stored dashboards and the alerting rules that look at
// that workload for that signal. A cell nothing looks at is a gap, unless the rules could not be read: a cell no panel
// draws is then "unknown", not a gap, because a rule may watch it. So is a cell a query may or may not look at.

export interface CoverageInput {
  workloads: Workload[]
  panels: PanelFacts[]
  rules: RuleFacts[]
  // false: the rules were not read (refused or failed); true also when none were asked for (no Prometheus: no rules)
  rulesRead: boolean
  // false: the list of dashboards could not be read, so no panel is known; a cell is unknown, never a gap
  panelsRead?: boolean
  columns: SignalColumns
}

const ORDER: Record<Via, number> = { named: 0, variable: 1, grouped: 2 }
const HIT_MAX = 5

const byVia = <T extends { via: Via }>(a: T, b: T) => ORDER[a.via] - ORDER[b.via]

/**
 * What a rule's own labels say of the workload (the labels its alerts carry): false when they name another namespace or
 * workload, "named" when they name this one, null when they say nothing of it.
 */
function labelsSay(rule: RuleFacts, w: Workload): 'named' | false | null {
  const ns = rule.labels.namespace
  if (ns && ns !== w.namespace) return false
  const name = rule.labels.deployment ?? rule.labels.workload ?? rule.labels.app
  if (name === undefined) return null
  return name === w.name ? 'named' : false
}

export function buildCoverage(i: CoverageInput): Row[] {
  const panelSignals = i.panels.map((p) => p.queries.map((q) => ({ q, signals: signalsOf(q.store, q.expr, p.kind) })))
  const ruleSignals = i.rules.map((r) => signalsOf('', r.query))
  return i.workloads.map((workload) => {
    const panels = new Map<Signal, PanelHit[]>()
    const rules = new Map<Signal, RuleHit[]>()
    const unclear = new Set<Signal>()
    i.panels.forEach((p, pi) => {
      for (const { q, signals } of panelSignals[pi]) {
        if (signals.length === 0) continue
        const via = looksAt(q.expr, workload)
        if (via === null) continue
        for (const s of signals) {
          if (via === 'unclear') {
            unclear.add(s)
            continue
          }
          const list = panels.get(s) ?? []
          if (!list.some((h) => h.dashboardId === p.dashboardId && h.panel === p.panel)) list.push({ dashboardId: p.dashboardId, dashboardTitle: p.dashboardTitle, panel: p.panel, title: p.title, via })
          panels.set(s, list)
        }
      }
    })
    i.rules.forEach((r, ri) => {
      if (ruleSignals[ri].length === 0) return
      const via = looksAt(r.query, workload)
      if (via === null) return
      // a rule that sets its own namespace or workload label for its alerts is that one's alone
      const says = labelsSay(r, workload)
      if (says === false) return
      const found = says ?? via
      for (const s of ruleSignals[ri]) {
        if (found === 'unclear') {
          unclear.add(s)
          continue
        }
        const list = rules.get(s) ?? []
        if (!list.some((h) => h.name === r.name)) list.push({ name: r.name, via: found })
        rules.set(s, list)
      }
    })
    const cells = {} as Record<Signal, Cell>
    let gaps = 0
    const untold: Signal[] = []
    for (const s of SIGNALS) {
      const p = (panels.get(s) ?? []).sort(byVia).slice(0, HIT_MAX)
      const r = (rules.get(s) ?? []).sort(byVia).slice(0, HIT_MAX)
      const empty = p.length === 0 && r.length === 0
      const pointed = [...p, ...r].some((h) => h.via !== 'grouped')
      // an alert on logs is the log store's ruler's, which is not read: a log cell is a gap by its panels alone
      const blind = !(i.panelsRead ?? true) || !(i.rulesRead || s === 'logs')
      const untellable = blind || unclear.has(s)
      const state: Cell['state'] = pointed ? 'covered' : !empty ? 'grouped' : untellable ? 'unknown' : 'gap'
      // a cell only grouped queries draw is a gap that may be a cover: it counts as one unless what could cover it was not read
      if ((state === 'gap' || (state === 'grouped' && !untellable)) && i.columns[s]) gaps++
      if (untellable && state !== 'covered' && i.columns[s]) untold.push(s)
      cells[s] = { panels: p, rules: r, state, ...(state === 'unknown' && !blind ? { filtered: true } : {}) }
    }
    return { workload, cells, gaps, untold }
  })
}

/** The rows with most gaps first, then by namespace and name. */
export function sortRows(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => b.gaps - a.gaps || a.workload.namespace.localeCompare(b.workload.namespace) || a.workload.name.localeCompare(b.workload.name))
}
