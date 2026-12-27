import type { Panel, Query } from '../model'
import type { PanelContext } from '../queries'
import { withSharedQueries } from '../sharedQuery'
import { queryUnits, unitsSaid } from './analysis/units'
import { resolveQueries } from './resolveQueries'
import type { ExplainInput } from './useViewAssist'

// What an author's question about a dashboard, a row or a tab is asked with: the Prometheus queries of the panels in
// that part, each written as its panel reads it (its row's variables, its filters), as one "panel" of the request
// "Explain this panel" makes. The server reads at most QUESTION_READS of them over the dashboard's range, so no more
// are sent, a query shared by two panels is sent once and a panel with a time of its own is left out.
export const QUESTION_READS = 4

// a variable still written in a query: the store would answer it with nothing. A replacement group (${1}) and a
// character class ([[:alpha:]]) are the query's own.
const UNFILLED = /\$\{?[A-Za-z_]|\[\[[A-Za-z_]\w*(:[^[\]]*)?\]\]/

export interface QuestionPanel {
  // the panel's key, and the panel as the view reads it (its own time written into ext, the variables of its title as values)
  name: string
  panel: Panel
  // what this panel is read with: its row's and its copy's variables, its filters
  ctx: Omit<PanelContext, 'widthPx'>
}

export interface QuestionScopeInput {
  cluster: string
  dashboardId: string
  // the panels of the part in the layout's order, and every panel of the dashboard (a shared query's source)
  parts: QuestionPanel[]
  panels: Record<string, Panel>
  // the name of the part: the dashboard's, the row's or the tab's title
  title: string
  question: string
  ctx: Omit<PanelContext, 'widthPx'>
  time: { from: string; to: string }
}

export interface QuestionScope {
  input: ExplainInput
  sent: number
  total: number
  // panels left out because they read a time of their own
  ownTime: number
}

export function questionScope(i: QuestionScopeInput): QuestionScope {
  const queries: Query[] = []
  const titles: string[] = []
  const units: string[] = []
  const seen = new Set<string>()
  let total = 0
  let ownTime = 0
  for (const part of i.parts) {
    const filled = withSharedQueries(part.panel, i.panels)
    const readable = resolveQueries(filled, part.ctx, filled.queries ?? []).filter((q) => (q.store || 'prometheus') === 'prometheus' && !q.hide && q.expr?.trim())
    if (readable.length === 0) continue
    if (part.panel.ext?.timeFrom || part.panel.ext?.timeShift) {
      ownTime += 1
      continue
    }
    const unitOf = queryUnits(filled, readable.map((q) => q.refId))
    let added = false
    for (const [n, q] of readable.entries()) {
      const id = JSON.stringify([q.expr, q.source ?? '', !!q.instant])
      if (seen.has(id)) continue
      seen.add(id)
      total += 1
      if (queries.length >= QUESTION_READS || UNFILLED.test(q.expr ?? '')) continue
      queries.push({ ...q, refId: `q${queries.length + 1}` })
      units.push(unitOf[n])
      added = true
    }
    if (added) {
      titles.push(part.panel.title || part.name)
    }
  }
  // the units come first: a long title is cut at its end
  const { unit, said } = unitsSaid(units, queries.map((x) => x.refId))
  const title = `${said}${titles.length > 0 ? `${i.title}: ${titles.join(', ')}` : i.title}`.slice(0, 200)
  return {
    input: {
      cluster: i.cluster, dashboardId: i.dashboardId, title, question: i.question,
      panel: { kind: 'timeseries', title, queries, ...(unit ? { fieldDefaults: { unit } } : {}) },
      // the filters are written into the queries already
      ctx: { ...i.ctx, adhoc: [] },
      time: i.time,
    },
    sent: queries.length,
    total,
    ownTime,
  }
}
