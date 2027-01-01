// The dashboard document dashboards-service stores and serves (apiVersion kubeast.io/dashboards/v1alpha1), as its
// Go model writes it (services/dashboards-service-go/internal/model/model.go): the fields the screens read, each
// optional where the Go field is omitempty. What the screens do not read stays in the document as it came.

import type { EditAccess, EditFacts } from './access'
import type { FolderSummary } from './folders'

export const API_VERSION = 'kubeast.io/dashboards/v1alpha1'
export const GRID_COLUMNS = 24
export const ROW_PIXELS = 30
// the space between two cells of a dashboard's grids, set on each grid from here: the sizes computed from it (a fitted
// height, a drag, an auto grid's columns) are what is drawn. A Tailwind gap step is 3.6 px here, not a whole pixel.
export const GRID_GAP_PIXELS = 8
export const MIN_REFRESH_SECONDS = 10
// a kiosk is a wall screen left open for hours, so its refresh is never faster than this (panels x 2 reads a minute at most)
export const KIOSK_MIN_REFRESH_SECONDS = 30

export type Ext = Record<string, unknown>

export interface Scope {
  cluster: string
  namespaces?: string[]
}

export interface Metadata {
  id?: string
  name: string
  title: string
  description?: string
  tags?: string[]
  folder?: string
  scope: Scope
  version?: number
}

export interface TimeRange {
  from: string
  to: string
}

export type Store = 'prometheus' | 'loki' | 'victorialogs' | 'tempo' | 'alertmanager'

export interface Query {
  refId: string
  store?: Store | string
  // which of the cluster's stores of that kind the query reads, by the name it was registered under; empty = the cluster's default store
  source?: string
  expr?: string
  legend?: string
  instant?: boolean
  // the editor's Read as choice "auto": the query reads the latest value for a table and a gauge and a range for the other kinds (instant holds the result for the kind the panel has)
  readAs?: 'auto'
  // a Prometheus query's exemplars, drawn by the time series panel as points that open their trace (range queries only)
  exemplar?: boolean
  minStep?: string
  hide?: boolean
  ext?: Ext
}

export interface ThresholdStep {
  value?: number | null
  color: string
}

export interface Thresholds {
  mode: 'absolute' | 'percentage' | string
  steps: ThresholdStep[]
}

export interface FieldConfig {
  // set where the panel is drawn, never saved (drawnPanel.ts): the zone a date is written in and the moment "from now" counts from
  zone?: string
  nowMs?: number
  unit?: string
  min?: number | null
  max?: number | null
  decimals?: number | null
  displayName?: string
  color?: { mode: string; token?: string }
  thresholds?: Thresholds
  mappings?: unknown[]
  noValue?: string
  links?: Link[]
}

export interface Override {
  matcher: { kind: string; value?: unknown }
  set: Record<string, unknown>
}

export interface Transform {
  id: string
  options?: unknown
  disabled?: boolean
  // Grafana's other keys as they came (filter: "apply to this query", topic)
  ext?: Ext
}

// Grafana 13's conditional rendering of a panel, row or tab: shown (or hidden) when all (match and, the default) or any
// (or) of its conditions hold.
export interface ShowCondition {
  kind: 'variable' | 'timeRangeSize' | 'data' | string
  variable?: string
  operator?: 'equals' | 'notEquals' | 'matches' | 'notMatches' | string
  value?: string
  hasData?: boolean
}

export interface ShowRule {
  visibility?: 'show' | 'hide' | string
  match?: 'and' | 'or' | string
  conditions: ShowCondition[]
}

// Grafana 13's auto grid layout: panels in order fill columns, at most maxColumns of them (3 unless set), each column at
// least as wide as the width mode (or columnWidth px) and each row as tall as the height mode (or rowHeight px).
export interface AutoGrid {
  maxColumns?: number
  columnWidthMode?: 'narrow' | 'standard' | 'wide' | 'custom' | string
  columnWidth?: number
  rowHeightMode?: 'short' | 'standard' | 'tall' | 'custom' | string
  rowHeight?: number
  fillScreen?: boolean
}

export interface Panel {
  title?: string
  description?: string
  kind: string
  queries?: Query[]
  fieldDefaults?: FieldConfig
  overrides?: Override[]
  transforms?: Transform[]
  options?: Record<string, unknown>
  repeat?: { variable: string; direction?: string; maxPerRow?: number }
  show?: ShowRule
  // the link to a library panel: a stored dashboard keeps only the id; a read adds the name, the library panel's version, how many dashboards use it, or that it is gone
  libraryPanel?: LibraryRef
  ext?: Ext
}

export interface LibraryRef {
  id: string
  name?: string
  version?: number
  uses?: number
  missing?: boolean
  // the read left the content out: the dashboard's library panels together are past what a read fills in
  tooLarge?: boolean
}

// A variable's link to a library variable: id is what is stored; a read adds the rest.
export interface VariableRef {
  id: string
  name?: string
  version?: number
  uses?: number
  missing?: boolean
  // the definition's read failed (not a refusal or a 404): nothing is known of whether it is there
  unread?: boolean
}

export interface VariableOption {
  text: string
  value: string
}

export type VariableKind = 'query' | 'custom' | 'interval' | 'textbox' | 'constant' | 'switch' | 'adhoc' | 'groupby' | 'cluster' | 'date'

export interface Variable {
  name: string
  label?: string
  kind: VariableKind | string
  store?: string
  // which of the cluster's metrics stores a query, group-by or ad hoc variable reads, as Query.source; empty = the default
  source?: string
  query?: { fn: string; expr?: string; label?: string }
  regex?: string
  sort?: number
  refresh?: 'load' | 'timeRange' | ''
  options?: VariableOption[]
  multi?: boolean
  includeAll?: boolean
  allValue?: string
  // Grafana's current as it came: {text, value}, each a string or a list
  current?: unknown
  // 0 shows the label and the picker, 1 the picker alone, 2 neither
  hide?: number
  ext?: Ext
  // the library variable this one's definition is (libraryVariables.ts); a dashboard keeps only its name, value and hide
  libraryVariable?: VariableRef
}

export interface LayoutItem {
  panel: string
  x: number
  y: number
  w: number
  h: number
}

export interface LayoutRow {
  title?: string
  y: number
  collapsed?: boolean
  items?: LayoutItem[]
  repeat?: string
  // a tab of Grafana 13: this row's panels and those of the rows after it up to the next tab
  tab?: boolean
  auto?: AutoGrid
  show?: ShowRule
  // the section's own variables: read and shown only while the section is open (at most SECTION_VARIABLES_MAX)
  variables?: Variable[]
  // the author's questions, shown as chips on the row (a tab's on the tab)
  questions?: string[]
  ext?: Ext
}

export interface Link {
  title?: string
  // empty (absent in the stored document) for a link of type dashboards
  url: string
  newTab?: boolean
  // 'dashboards': the dashboards that carry all of `tags` (in one menu with asDropdown, else each a link)
  type?: 'dashboards'
  tags?: string[]
  asDropdown?: boolean
  // the dashboard's time range, and its variables' values, are added to the address
  keepTime?: boolean
  includeVars?: boolean
  // a click on a point of a time series or a row of a table goes to this link with no menu (one link of a panel)
  oneClick?: boolean
}

// An entry of spec.annotations, kept from Grafana: `ext` holds its other keys as they came.
export interface Annotation {
  name: string
  store?: string
  expr?: string
  color?: string
  enable: boolean
  ext?: Ext
}

export interface Spec {
  time: TimeRange
  annotations?: Annotation[]
  refresh?: string
  timezone?: string
  // the time picker's settings: the first day of a week, the month a fiscal year starts (0 January … 11), how far behind
  // now a range ends (1m) and whether the picker is hidden
  weekStart?: 'saturday' | 'sunday' | 'monday'
  fiscalYearStartMonth?: number
  nowDelay?: string
  hideTimePicker?: boolean
  cursorSync?: 'none' | 'shared' | 'sharedTooltip' | ''
  variables?: Variable[]
  panels: Record<string, Panel>
  layout: { items?: LayoutItem[]; rows?: LayoutRow[]; auto?: AutoGrid }
  links?: Link[]
  // the author's questions about the whole dashboard, shown as chips above the panels
  questions?: string[]
  ext?: Ext
}

export interface Dashboard {
  apiVersion: string
  kind: 'Dashboard'
  metadata: Metadata
  spec: Spec
  source?: { kind: string; schemaVersion?: number; uid?: string }
}

// Who sees a dashboard: its owner, everyone who reads its cluster, or the owner and the people of the teams it names.
export type Visibility = 'private' | 'shared' | 'team'

// A team of the core by its id (organizations.id): made in Admin ('manual') or from the groups of a sign-in ('oidc').
export interface TeamRef {
  id: number
  name: string
  source: 'manual' | 'oidc'
}

// GET /api/v1/dashboards/{id}: the document and what it does not hold.
export interface DashboardEnvelope extends EditFacts {
  dashboard: Dashboard
  visibility: Visibility
  // the teams a dashboard of visibility team is shared with
  teams?: TeamRef[]
  owner_user_id: string
  // the caller's permissions let them change the dashboard; an older service leaves it out
  can_edit?: boolean
  // the caller gives the dashboard to others (its owner, an administrator of its cluster); an older service leaves it out
  can_manage?: boolean
  // told to those who give it: others do not see it until its owner shares it again
  hidden_from_others?: boolean
  // told to an administrator who opened it: when their access ends
  admin_access_until?: string
  // told to its owner, of the last 30 days: who opened it as an administrator and who made them its owner
  admin_access?: AccessNote[]
  transferred_by?: AccessNote
  created_at: string
  updated_at: string
  // when a temporary dashboard ends; the service leaves the key out for any other
  expires_at?: string
  // the dashboard is kept from files: no person changes it; missing = its file is gone, so it can be deleted
  provisioned?: Provisioned
}

// GET /api/v1/dashboards/teams.
export interface TeamChoices {
  // those to share with (the caller's own first), for a person who writes a dashboard; none for one who only reads
  teams: TeamRef[]
  // there are more than the list holds: search by name
  more: boolean
  // the ids of the caller's own teams
  mine: number[]
}

// A dashboard in GET /api/v1/dashboards.
export interface Provisioned {
  source: string
  missing: boolean
}

export interface DashboardSummary extends EditFacts {
  // in the list: the person or a team of theirs was given it (not by an administrator's own access)
  given?: boolean
  id: string
  name: string
  title: string
  folder: string
  tags: string[]
  scope: Scope
  visibility: Visibility
  teams?: TeamRef[]
  owner_user_id: string
  version: number
  updated_at: string
  expires_at?: string
  provisioned?: Provisioned
  // the start of the description (at most 200 characters); the key is left out for none
  description?: string
}

export interface DashboardList {
  items: DashboardSummary[]
  total: number
  // more rows than the service reads at once: the list is cut
  more: boolean
  // with more, where the next page starts (?after=)
  next?: string
  // the service could not read the person's teams: team dashboards are not in the list
  teams_unread?: boolean
  // [] when no folder has a permission list: GET /folders is then not asked
  folders?: FolderSummary[]
}

// A problem the service found in a document, at its JSON path (spec.panels.cpu.queries[0].expr).
export interface Problem {
  path: string
  message: string
}

export interface AccessNote {
  by: { id: string; name: string; email: string }
  at: string
  until?: string
  // the name could not be read, which is not a deleted user
  name_unread?: boolean
}

// POST /api/v1/dashboards/validate: the check a save makes, without saving.
export interface ValidateAnswer {
  valid: boolean
  problems: Problem[]
  // what a save would refuse for the folder; not a problem of the document
  refusals?: SaveRefusal[]
  // the permission list of the folder of a shared dashboard, where the person may put one there: none, one that lets
  // everyone in, or one that does not
  place?: { list: 'none' | 'open' | 'narrowed' }
}

export interface SaveRefusal {
  code: string
  path: string
  message: string
}

// What a create or an update sends; an update's document carries the version it was read at.
export interface SaveBody {
  dashboard: Dashboard
  visibility?: Visibility
  // with visibility team: the ids of the teams to share with; an update that leaves it out keeps the teams it has
  teams?: number[]
  // "owner" = view only for others; sent only when the person changed it (an update that leaves it out keeps it)
  edit_access?: EditAccess
  // the owner's yes to showing it to more people; sent only after the service asked (409 dashboard_widens)
  confirm_widen?: boolean
  message?: string
  // a create only: the dashboard ends this many hours after it is saved (GET /dashboards/temporary says the most)
  expires_in_hours?: number
}

/** GET /api/v1/dashboards/temporary: only while the service has temporary dashboards on. */
export interface TemporaryLimits {
  max_hours: number
}

// A kept version, newest first (the service keeps the last ones for a while: its retention values).
export interface VersionRow {
  version: number
  author_user_id: string
  message: string
  created_at: string
}

/** GET /dashboards/{id}/versions/{v}: the document version v saved, with the dashboard's id and that number. */
export interface VersionDocument {
  version: number
  dashboard: Dashboard
}

// POST /import and /import/preview: the Grafana dashboard as Grafana exports it, and where it goes. An empty cluster
// is "*", picked through the dashboard's cluster variable.
export interface ImportBody {
  grafana: unknown
  name?: string
  folder?: string
  cluster?: string
  visibility?: 'private' | 'shared'
  message?: string
  // values for the constants a file shared for another Grafana asks for, by name; one left out takes the file's default
  inputs?: Record<string, string>
}

/** What an import by a dashboard's number on grafana.com sends: the number and where the dashboard goes, no JSON. */
export interface ImportByNumberBody {
  gnet_id: number
  name?: string
  folder?: string
  cluster?: string
  visibility?: 'private' | 'shared'
  message?: string
}

/** The answer of the service that has the import by number on: the one host it reads. */
export interface GrafanaComStatus {
  host: string
  max_bytes: number
}

export interface Finding {
  path: string
  reason: string
}

// What the import did with each key of the Grafana document.
export interface ImportReport {
  panels: number
  preserved: string[]
  dropped: string[]
  adjusted: Finding[]
  unsupported: Finding[]
  // the Grafana defaults and drawing switches the import wrote into the panels (left out where there are none)
  filled?: Finding[]
  // the constants the file asked for and what was put in their place (a service that does not fill them in leaves it out)
  inputs?: ImportInput[]
  // the file's editable is false: the dashboard comes in locked
  locked?: boolean
}

/** A constant a file shared for another Grafana asks for (its __inputs of type constant). */
export interface ImportInput {
  name: string
  label: string
  description: string
  // what was put in: the value sent, else the file's default
  value: string
  // there was no value to put in: the name stays in the dashboard as text
  empty: boolean
  // the name is in the dashboard
  used: boolean
}

export interface ImportPreview {
  valid: boolean
  problems: Problem[]
  // the document as the import would store it, without its id and version; null when the conversion failed
  dashboard: Dashboard | null
  visibility: string
  report: ImportReport | null
  // why the import would be refused although the document is valid
  refusals?: SaveRefusal[]
}

export interface ImportAnswer extends DashboardEnvelope {
  report: ImportReport
  // the name made from the title was taken in the folder: the one the import gave it in its place
  renamed_from?: string
}

export const EXPORT_FORMATS = ['classic', 'classic-shared', 'v2', 'v2-shared'] as const
export type ExportFormat = typeof EXPORT_FORMATS[number]

export interface ExportAnswer {
  format: ExportFormat
  grafana: unknown
  report: { inputs: string[]; adjusted: Finding[] }
}

// The theme tokens a colour of the model may name (the service's ColorTokens).
export const COLOR_TOKENS = [
  'series-1', 'series-2', 'series-3', 'series-4', 'series-5', 'series-6', 'series-7', 'series-8', 'series-9', 'series-10',
  'state-ok', 'state-warn', 'state-crit', 'state-info', 'neutral',
] as const

// The service's name rules (internal/model): a dashboard's name, a panel's key, a variable's name.
export const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/
export const PANEL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/
export const VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

// The panel kinds the screens draw (datagrid, alertlist, dashlist, annolist, issues and nodeGraph read for themselves or only show: panels/listKinds.ts; nativehistogram is Prometheus's native histograms, from the answer's histogram samples; flamegraph reads series that name a stack, geomap series that name a place, canvas draws its own elements); every other kind is kept as it came and drawn as a placeholder.
export const DRAWN_KINDS = ['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'logs', 'text', 'traces', 'heatmap', 'histogram', 'barchart', 'piechart', 'state-timeline', 'status-history', 'trend', 'xychart', 'candlestick', 'datagrid', 'alertlist', 'dashlist', 'annolist', 'nodeGraph', 'boxplot', 'hostmap', 'nativehistogram', 'flamegraph', 'canvas', 'geomap', 'issues', 'slo'] as const
export type DrawnKind = typeof DRAWN_KINDS[number]

export function isDrawn(kind: string): kind is DrawnKind {
  return (DRAWN_KINDS as readonly string[]).includes(kind)
}
