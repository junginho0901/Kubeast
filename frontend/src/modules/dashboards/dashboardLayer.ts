// What a dashboard tells the floating chat (useAIContext): which dashboard, on which cluster and time range, and each
// panel on the page as the panel itself says it (PanelFrame's tell, from panelState) — never a value, no count or
// metric name the panel did not draw or the server did not send (a panel's queries are told as the screen lists them, cut when long), and a drawing kept after a failed refresh as older,
// without its numbers.

import type { AIContextInput } from '@/hooks/useAIContext'
import { MAX_LAYER_BYTES } from '@/utils/aiContext/tokenBudget'
import { commonReasonOf, type PanelShown } from './panelState'

export interface DashboardAbout {
  id: string
  title: string
  cluster: string
  from: string
  to: string
  fromMs?: number
  toMs?: number
  // the dashboard's panels, on the page or not (a folded row's are not)
  panels: number
  // before the panels: the time range could not be read, or the variables are being read
  state: 'shown' | 'range_invalid' | 'variables_loading'
  // the auto refresh as the address writes it ('' when off) and the viewer's pause of it
  refresh?: string
  paused?: boolean
  // the time zone the view draws in ('' is the viewer's own)
  timezone?: string
  // the view's edit mode: the layout and panels are being changed here, with unsaved changes or not (nothing is saved until the person presses Save)
  editing?: { dirty: boolean }
  // the title of the panel opened large, and whether the time range is no longer the dashboard's own (a dragged span, zoom out, a step back or forward, another choice)
  enlarged?: string
  zoomed?: boolean
  // the annotation layers the viewer switched off (fixed kind names), the dashboard saved by someone else since this page read it, and the dashboard locked against changes
  layersOff?: string[]
  changedElsewhere?: boolean
  locked?: boolean
  // the panels that are library panels (a panel kept once that other dashboards use too): the panel's name here, the library panel's name and how many dashboards use it, never a value; a change of one is saved to the library panel and reaches all of them
  libraryPanels?: Array<{ key: string; name: string; uses: number; missing: boolean }>
  // the variables that are library variables (a definition kept once that other dashboards use too), as libraryPanels
  libraryVariables?: Array<{ name: string; library: string; uses: number; missing: boolean; unread?: boolean }>
  // Grafana 13 layout and filters as the page stands (never a value): the tabs and the chosen one, the rows and panels a
  // show rule hides (their titles), the repeats with the copies drawn and the values left out, the ad hoc filters sent
  structure?: {
    tabs?: Array<{ title: string; chosen: boolean }>
    hidden?: string[]
    repeats?: Array<{ title: string; drawn: number; left_out: number }>
    // the key and the operator only: a value comes from the address and is never put in what the chat reads
    filters?: Array<{ key: string; operator: string; values?: number }>
    filters_refused?: number
    // show rules on data not read, or not read whole, for the per-view cap on reads: those stay shown
    data_checks_left_out?: number
    // the open sections' own variables: the section and the variables' names (never their values)
    section_variables?: Array<{ section: string; names: string[] }>
  }
}

/** What the view's mode, large panel and hand-picked range add to the layer's words. */
function viewWords(about: DashboardAbout): string {
  return [
    about.editing ? ` · being edited (${about.editing.dirty ? 'unsaved changes' : 'no changes yet'})` : '',
    about.enlarged !== undefined ? ` · panel ${about.enlarged || '(untitled)'} opened large` : '',
    about.zoomed ? ' · time range is not the dashboard\'s own (picked by hand or moved)' : '',
    about.structure?.tabs?.length ? ` · tab ${about.structure.tabs.find((x) => x.chosen)?.title || '(untitled)'} of ${about.structure.tabs.length} chosen, the other tabs not read` : '',
    about.structure?.hidden?.length ? ` · ${about.structure.hidden.length} hidden by show rules` : '',
    about.structure?.filters?.length ? ` · ${about.structure.filters.length} ad hoc filters sent` : '',
    about.changedElsewhere ? ' · saved by someone else since this page was read' : '',
    about.locked ? ' · locked against changes' : '',
    about.libraryPanels?.length ? ` · ${about.libraryPanels.length} library panels (${about.libraryPanels.map((l) => (l.missing ? `${l.name || l.key} cannot be read or is gone` : `${l.name || l.key} used by ${l.uses}`)).join(', ')}), a change to one reaches every dashboard using it` : '',
    about.libraryVariables?.length ? ` · ${about.libraryVariables.length} library variables (${about.libraryVariables.map((l) => (l.unread ? `$${l.name} not read` : l.missing ? `$${l.name} cannot be read or is gone` : `$${l.name} used by ${l.uses}`)).join(', ')}), a change to one reaches every dashboard using it` : '',
  ].join('')
}

// the most panels told one by one (the layer's 8 KiB budget); the counts by state hold them all
const PANELS_TOLD = 40
// the longest shared failure reason the layer carries
const MAX_REASON = 200

// the room kept free in the layer's data for the counts added after the panels
const BUDGET_MARGIN = 256

const bytesOf = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length

/** The panels told with their queries while the whole data still fits the layer's budget; the later panels' queries are left out and counted. */
function withQueryBudget(data: Record<string, unknown>, told: Array<{ name: string } & PanelShown>): { panels: typeof told; omitted: number } {
  // a panel that had queries and loses them says how many (queries_omitted); the room counts that field for every such panel
  const bare = told.map(({ queries, queries_more, ...rest }) => (queries ? { ...rest, queries_omitted: queries.length + (queries_more ?? 0) } : rest))
  let room = MAX_LAYER_BYTES - BUDGET_MARGIN - bytesOf({ ...data, panels: bare })
  let omitted = 0
  let full = false
  const panels = told.map((p, i) => {
    if (!p.queries) return bare[i] as typeof p
    const cost = full ? Infinity : bytesOf({ queries: p.queries, queries_more: p.queries_more }) + 2
    if (cost <= room) {
      room -= cost
      return p
    }
    full = true
    omitted += p.queries.length + (p.queries_more ?? 0)
    return bare[i] as typeof p
  })
  return { panels, omitted }
}

export const WORDS: Record<PanelShown['state'], string> = {
  shown: 'shown',
  loading: 'reading',
  cancelled: 'read cancelled',
  limited: 'past the read limit',
  too_heavy: 'too heavy to read (the metrics store or the query pool stopped it at a limit)',
  refused: 'refused',
  failed: 'failed',
  refresh_failed: 'refresh failed',
  no_prometheus: 'no Prometheus',
  no_store: 'no log or trace store on this cluster',
  out_of_scope: 'outside your namespaces',
  no_data: 'no data',
  not_drawn: 'not drawn',
  text: 'text',
  not_read: 'not read yet (off the screen)',
}

export function dashboardLayer(about: DashboardAbout, panels: Record<string, PanelShown>): AIContextInput {
  const data: Record<string, unknown> = {
    screen: 'dashboard', dashboard_id: about.id, title: about.title, cluster: about.cluster, state: about.state,
    range: { from: about.from, to: about.to, ...(about.fromMs !== undefined && about.toMs !== undefined ? { from_ms: about.fromMs, to_ms: about.toMs } : {}) },
    panels_total: about.panels,
    ...(about.timezone ? { time_zone: about.timezone } : {}),
    ...(about.refresh !== undefined ? { refresh: about.refresh ? { every: about.refresh, paused: !!about.paused } : { every: 'off' } } : {}),
    ...(about.editing ? { editing: true, unsaved_changes: about.editing.dirty } : {}),
    ...(about.enlarged !== undefined ? { enlarged_panel: about.enlarged } : {}),
    ...(about.zoomed ? { range_picked_by_hand: true } : {}),
    ...(about.layersOff?.length ? { annotation_layers_off: about.layersOff } : {}),
    ...(about.changedElsewhere ? { changed_elsewhere: true } : {}),
    ...(about.locked ? { locked: true } : {}),
    ...(about.libraryPanels?.length ? { library_panels: about.libraryPanels.map((l) => ({ panel: l.key, library: l.name, ...(l.missing ? { missing: true } : { used_by_dashboards: l.uses }) })) } : {}),
    ...(about.libraryVariables?.length ? { library_variables: about.libraryVariables.map((l) => ({ variable: l.name, library: l.library, ...(l.missing || l.unread ? {} : { used_by_dashboards: l.uses }), ...(l.missing ? { missing: true } : {}), ...(l.unread ? { unread: true } : {}) })) } : {}),
    ...(about.structure && Object.values(about.structure).some((v) => (Array.isArray(v) ? v.length > 0 : !!v)) ? { structure: about.structure } : {}),
  }
  const head = `Dashboard ${about.title} on ${about.cluster || 'no cluster'}${viewWords(about)}`
  if (about.state === 'range_invalid') return { source: 'base', summary: `${head} · its time range could not be read`, data }
  if (about.state === 'variables_loading') return { source: 'base', summary: `${head} · reading its variables`, data }
  const list = Object.entries(panels).map(([name, p]) => ({ name, ...p }))
  const counts = new Map<PanelShown['state'], number>()
  for (const p of list) counts.set(p.state, (counts.get(p.state) ?? 0) + 1)
  data.panels_on_page = list.length
  data.panel_states = Object.fromEntries(counts)
  // the reason that several panels share, as the dashboard's head says it once (never a value), kept short and put in
  // the data before the room for the queries is counted, so it never pushes the later panels past the layer's size
  const common = commonReasonOf(panels)
  const reason = common ? (common.reason.length > MAX_REASON ? `${common.reason.slice(0, MAX_REASON - 1)}…` : common.reason) : ''
  if (common) data.common_failure = { panels: common.panels, reason }
  // a range that ends at now: a time series draws its last interval as far as it is filled, so its last point can sit low only
  // because the interval is not over; said once for the dashboard (a panel that left the interval out says `partial_interval: hidden`)
  if (about.to === 'now' && list.some((p) => p.kind === 'timeseries' && p.state === 'shown' && p.partial_interval !== 'hidden')) data.last_interval_partial = true
  const budgeted = withQueryBudget(data, list.slice(0, PANELS_TOLD))
  data.panels = budgeted.panels
  if (budgeted.omitted > 0) data.queries_omitted = budgeted.omitted
  const said = [...counts].map(([state, n]) => `${n} ${WORDS[state]}`).join(', ')
  // the panels drawing an answer older than their failed refresh (refresh failed, or past the read limit), each with
  // its refresh_failed: never told as the answer of now
  const older = list.filter((p) => p.refresh_failed).length
  if (older > 0) data.panels_drawing_older = older
  const olderSaid = older > 0 ? `; ${older} drawing what was read before a failed refresh` : ''
  const pausedSaid = about.refresh && about.paused ? ` · refresh every ${about.refresh} paused by the viewer` : ''
  const commonSaid = common ? ` · ${common.panels} panels failed the same way: ${reason}` : ''
  return { source: 'base', summary: `${head} · ${list.length} of ${about.panels} panels on the page${said ? `: ${said}` : ''}${olderSaid}${commonSaid}${pausedSaid}`, data }
}
