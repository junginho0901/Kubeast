// The plan of a dashboard the AI builder writes, as ai-service sends it beside the dashboards module's write
// (app/services/ai/dashboard_plan.py plan_of): on the approval card when its check passed, under the call when it did
// not. What the person reads before a dashboard is saved: its panels with their queries and what the check found of
// each, its variables, its cluster, and for a change of a saved dashboard what the change adds, changes, keeps or removes.

export interface PlanQuery {
  refId: string
  store: string
  expr: string
  check: string
  series: number
  message?: string
  source?: string // the store it is read from, when not the cluster's default one
  // the largest numbers the check's instant read answered, with the labels that tell their series apart; for the person alone
  now?: PlanNow[]
}

export interface PlanNow {
  labels: Record<string, string>
  value: number
}

export interface PlanPanel {
  id: string
  title: string
  kind: string
  unit: string
  queries: PlanQuery[]
  problem?: string
  change?: string
  tries?: number
}

export interface PlanVariable {
  name: string
  kind: string
  value: string
  change?: string
  // the variable is a library variable's link
  library?: boolean
  // what the check's read of a query variable found (dashboard_builder._read_variables), with the number of values of an
  // "ok" one and the server's reason of any other; none for a variable the check does not read
  check?: string
  values?: number
  // the store cut the list at its limit: there are more than `values`
  truncated?: boolean
  message?: string
}

// A field's value as the plan shows it (dashboard_plan.field_value): its text, and how many items and letters past it.
export interface PlanValue {
  text: string
  more?: number
  cut?: number
}

// What a write sets or changes besides panels and variables (dashboard_plan.fields_of): a create's visibility and each
// member its document sets, or a change's added, changed or removed members with their values before and after.
export interface PlanField {
  field: string
  change?: string
  before?: PlanValue
  after?: PlanValue
}

// The conversion report of a Grafana import (dashboard_builder.report_of): its counts and the first of each list.
export interface PlanReport {
  panels: number
  counts: { preserved: number; dropped: number; adjusted: number; unsupported: number; filled?: number }
  preserved: string[]
  dropped: string[]
  adjusted: { path: string; reason: string }[]
  unsupported: { path: string; reason: string }[]
}

// One thing the code changed in the draft before the check (dashboard_fill, dashboard_grounds): codes, never a sentence.
export interface PlanFilled {
  code: string
  why?: string
  panel?: string
  ref?: string
  before?: string // what was there, written out
}

// One signal of a whole look, or one thing asked and not put (dashboard_signals.checklist). Codes, and for an asked row
// the person's thing in the model's words.
export interface PlanSignal {
  signal: string
  state: string
  why?: string
}
export interface PlanAsked {
  what: string
  why?: string // the model's words; why_code, where the code knows better, replaces them
  why_code?: string
}
export interface PlanChecklist {
  rows: PlanSignal[]
  asked: PlanAsked[]
}

export interface DashboardPlan {
  filled?: PlanFilled[]
  checklist?: PlanChecklist
  tool: string
  title: string
  name: string
  cluster: string
  time: { from: string; to: string }
  variables: PlanVariable[]
  panels: PlanPanel[]
  schema: { path: string; message: string }[]
  problems: number
  checked: Record<string, number>
  fields: PlanField[]
  more_fields?: number
  // each store a query was read over less than the dashboard's time of, with the seconds read (dashboard_builder)
  shortened: { store: string; read_seconds: number; time_seconds: number }[]
  more_panels?: number
  // the templates the cluster has every metric of and this dashboard's queries share names with (dashboard_builder.template_hints)
  templates: { id: string; title: string; shared: string[] }[]
  removed?: { id: string; title: string }[]
  // the panels and variables that lose a value the AI was given only hidden, by name (dashboard_draft.hidden_change)
  hidden_gone?: string[]
  // the same panels and variables one by one: `of` says which each name is (two of one title are two)
  hidden_had?: { of: string; name: string }[]
  // an import's plan: what the conversion did with each key of the Grafana document (the queries are not run)
  report?: PlanReport
}

// the most names a line of them shows; the rest are counted
export const NAMES_SHOWN = 40
export const namesLine = (t: (key: string, o: Record<string, unknown>) => string, names: readonly string[]): string => {
  const shown = names.slice(0, NAMES_SHOWN).join(', ')
  return names.length > NAMES_SHOWN ? t('aiChat.plan.hiddenGoneMore', { names: shown, count: names.length - NAMES_SHOWN, defaultValue: '{{names}} and {{count}} more' }) : shown
}

/** A length of time as a dashboard's time writes it: 30d, 6h, 15m or 45s (dashboard_builder.span_words). */
export function spanText(seconds: number): string {
  for (const [unit, size] of [['d', 86400], ['h', 3600], ['m', 60]] as const) {
    if (seconds >= size && seconds % size === 0) return `${seconds / size}${unit}`
  }
  return `${seconds}s`
}

// The fields the plan names by a word of their own (dashboard_plan.FIELDS and the visibility); any other is its path.
export const FIELD_NAMES: readonly string[] = ['visibility', 'edit_access', 'title', 'name', 'description', 'folder', 'tags', 'namespaces', 'time', 'refresh', 'timezone', 'cursorSync', 'links', 'annotations', 'layout']

// What a query's check found that keeps the dashboard from a card (dashboard_plan.PROBLEM_CHECKS).
export const PROBLEM_CHECKS: ReadonlySet<string> = new Set(['error', 'empty', 'forbidden', 'out_of_scope', 'no_store'])
export const CHECKS: readonly string[] = ['ok', 'empty', 'error', 'forbidden', 'out_of_scope', 'no_store', 'unchecked', 'kept', 'pending', 'time', 'busy']
export const VARIABLE_CHECKS: readonly string[] = ['ok', 'empty', 'error', 'forbidden', 'no_store', 'unchecked', 'time', 'busy', 'not_checked']
export const CHANGES: readonly string[] = ['added', 'changed', 'kept', 'removed']

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)
const known = (v: unknown, among: readonly string[]): string | undefined => (typeof v === 'string' && among.includes(v) ? v : undefined)

function nowOf(v: unknown): PlanNow[] | undefined {
  const out = (Array.isArray(v) ? v : []).flatMap((x) => (isObject(x) && typeof x.value === 'number' && Number.isFinite(x.value)
    ? [{ labels: Object.fromEntries(Object.entries(isObject(x.labels) ? x.labels : {}).map(([k, l]) => [k, text(l)])), value: x.value }]
    : []))
  return out.length ? out.slice(0, 3) : undefined
}

function queryOf(v: unknown): PlanQuery | null {
  if (!isObject(v)) return null
  const now = nowOf(v.now)
  return { refId: text(v.refId), store: text(v.store), expr: text(v.expr), check: known(v.check, CHECKS) ?? 'pending', series: count(v.series), message: text(v.message) || undefined, source: text(v.source) || undefined, ...(now ? { now } : {}) }
}

function variableOf(v: Record<string, unknown>): PlanVariable {
  const check = known(v.check, VARIABLE_CHECKS)
  return {
    name: text(v.name), kind: text(v.kind), value: text(v.value), change: known(v.change, CHANGES), ...(v.library === true ? { library: true } : {}),
    ...(check ? { check, values: count(v.values), ...(v.truncated === true ? { truncated: true } : {}), message: text(v.message) || undefined } : {}),
  }
}

function valueOf(v: unknown): PlanValue | undefined {
  if (!isObject(v)) return undefined
  return { text: text(v.text), more: count(v.more) || undefined, cut: count(v.cut) || undefined }
}

function fieldOf(v: unknown): PlanField | null {
  if (!isObject(v) || typeof v.field !== 'string' || !v.field) return null
  return { field: v.field, change: known(v.change, CHANGES), before: valueOf(v.before), after: valueOf(v.after) }
}

function panelOf(v: unknown): PlanPanel | null {
  if (!isObject(v) || typeof v.id !== 'string') return null
  const queries = Array.isArray(v.queries) ? v.queries.map(queryOf).filter((q): q is PlanQuery => q !== null) : []
  return {
    id: v.id, title: text(v.title), kind: text(v.kind), unit: text(v.unit), queries,
    problem: text(v.problem) || undefined, change: known(v.change, CHANGES), tries: count(v.tries) || undefined,
  }
}

export const FILLED_CODES: readonly string[] = ['layout_item_removed', 'min_step', 'placed', 'laid_out_again', 'shared', 'threshold_removed', 'threshold_unsure', 'from_template', 'template_not_put', 'level_by_words', 'not_put_no_store', 'not_put_forbidden', 'not_put_unread', 'not_put_level_unread', 'not_put_no_level', 'not_put_no_lines', 'not_put_no_trace_metric', 'first_value_unset', 'from_ignored', 'window_widened', 'window_empty', 'line_widened', 'reads_every_namespace']
export const SIGNALS: readonly string[] = ['requests', 'errors', 'latency', 'saturation', 'logs', 'traces', 'cpu', 'memory', 'disk', 'network', 'restarts', 'not_ready']
export const SIGNAL_STATES: readonly string[] = ['present', 'unavailable', 'left_out', 'unknown']
export const SIGNAL_REASONS: readonly string[] = ['no_store', 'forbidden', 'unread', 'names_unread', 'no_metric_name', 'not_checked', 'names_truncated', 'label_only']

function filledOf(v: unknown): PlanFilled | null {
  if (!isObject(v)) return null
  const code = known(v.code, FILLED_CODES)
  if (!code) return null
  const before = Array.isArray(v.before) ? v.before.filter((n) => typeof n === 'number').join(', ') : text(v.before)
  return { code, why: text(v.why) || undefined, panel: text(v.panel) || undefined, ref: text(v.ref) || undefined, before: before || undefined }
}

function checklistOf(v: unknown): PlanChecklist | undefined {
  if (!isObject(v)) return undefined
  const rows = (Array.isArray(v.rows) ? v.rows.filter(isObject) : []).flatMap((r) => {
    const signal = known(r.signal, SIGNALS)
    const state = known(r.state, SIGNAL_STATES)
    return signal && state ? [{ signal, state, why: known(r.why, SIGNAL_REASONS) }] : []
  })
  const asked = (Array.isArray(v.asked) ? v.asked.filter(isObject) : []).flatMap((a) =>
    text(a.what) ? [{ what: text(a.what), why: text(a.why) || undefined, why_code: known(a.why_code, SIGNAL_REASONS) }] : [])
  return rows.length || asked.length ? { rows, asked } : undefined
}

function reportOf(v: unknown): PlanReport | undefined {
  if (!isObject(v)) return undefined
  const counts = isObject(v.counts) ? v.counts : {}
  const names = (x: unknown): string[] => (Array.isArray(x) ? x.filter((n): n is string => typeof n === 'string') : [])
  const findings = (x: unknown) => (Array.isArray(x) ? x.filter(isObject).map((f) => ({ path: text(f.path), reason: text(f.reason) })) : [])
  return {
    panels: count(v.panels),
    counts: { preserved: count(counts.preserved), dropped: count(counts.dropped), adjusted: count(counts.adjusted), unsupported: count(counts.unsupported), ...(count(counts.filled) > 0 ? { filled: count(counts.filled) } : {}) },
    preserved: names(v.preserved), dropped: names(v.dropped), adjusted: findings(v.adjusted), unsupported: findings(v.unsupported),
  }
}

/** The plan a tool call carries, read as its shape says, or null for anything else. */
export function planOf(value: unknown): DashboardPlan | null {
  if (!isObject(value) || !Array.isArray(value.panels)) return null
  const time = isObject(value.time) ? value.time : {}
  const checked = isObject(value.checked) ? Object.fromEntries(Object.entries(value.checked).map(([k, v]) => [k, count(v)])) : {}
  return {
    tool: text(value.tool), title: text(value.title), name: text(value.name), cluster: text(value.cluster),
    time: { from: text(time.from), to: text(time.to) },
    variables: Array.isArray(value.variables)
      ? value.variables.filter(isObject).map(variableOf)
      : [],
    panels: value.panels.map(panelOf).filter((p): p is PlanPanel => p !== null),
    schema: Array.isArray(value.schema) ? value.schema.filter(isObject).map((p) => ({ path: text(p.path), message: text(p.message) })) : [],
    problems: count(value.problems),
    checked,
    fields: Array.isArray(value.fields) ? value.fields.map(fieldOf).filter((f): f is PlanField => f !== null) : [],
    more_fields: count(value.more_fields) || undefined,
    shortened: Array.isArray(value.shortened)
      ? value.shortened.filter(isObject).map((s) => ({ store: text(s.store), read_seconds: count(s.read_seconds), time_seconds: count(s.time_seconds) }))
        .filter((s) => s.store && s.read_seconds > 0 && s.time_seconds > s.read_seconds)
      : [],
    templates: Array.isArray(value.templates)
      ? value.templates.filter(isObject).map((x) => ({ id: text(x.id), title: text(x.title), shared: Array.isArray(x.shared) ? x.shared.filter((n): n is string => typeof n === 'string') : [] })).filter((x) => x.id && x.title)
      : [],
    more_panels: count(value.more_panels) || undefined,
    removed: Array.isArray(value.removed) ? value.removed.filter(isObject).map((p) => ({ id: text(p.id), title: text(p.title) })) : undefined,
    hidden_gone: Array.isArray(value.hidden_gone) ? value.hidden_gone.filter((n): n is string => typeof n === 'string') : undefined,
    hidden_had: Array.isArray(value.hidden_had)
      ? value.hidden_had.filter(isObject).map((e) => ({ of: JSON.stringify(e.of ?? null), name: text(e.name) }))
      : undefined,
    report: reportOf(value.report),
    filled: Array.isArray(value.filled) ? value.filled.map(filledOf).filter((f): f is PlanFilled => f !== null) : undefined,
    checklist: checklistOf(value.checklist),
  }
}

/** The plans of the calls whose check kept the dashboard from a card: those with a card show theirs on it. */
export function heldPlans(toolCalls: unknown[] | undefined): { key: string; plan: DashboardPlan }[] {
  const out: { key: string; plan: DashboardPlan }[] = []
  for (const [i, tc] of (toolCalls ?? []).entries()) {
    if (!isObject(tc) || tc.approval_id) continue
    const plan = planOf(tc.plan)
    if (plan) out.push({ key: `${String(tc.call_id ?? i)}-${plan.tool}`, plan })
  }
  return out
}

/** What the plan tells the floating chat, in its words (useAIContext): one line, and the panels with their checks. */
export function planLayer(plan: DashboardPlan): { source: string; part?: boolean; summary: string; data: Record<string, unknown> } {
  const name = plan.title || plan.name || 'untitled'
  const verdict = plan.problems > 0
    ? `not saved: the check found ${plan.problems} problem${plan.problems === 1 ? '' : 's'}`
    : 'checked, waiting for the approval on its card'
  const unanswered = plan.variables.filter((v) => (v.check && v.check !== 'ok') || v.truncated)
  return {
    source: 'DashboardPlan', part: true,
    summary: `Dashboard plan "${name}" on cluster ${plan.cluster || '-'}: ${plan.panels.length} panel${plan.panels.length === 1 ? '' : 's'}, ${verdict}.`,
    data: {
      tool: plan.tool,
      cluster: plan.cluster,
      problems: plan.problems,
      panels: plan.panels.map((p) => ({ id: p.id, title: p.title, kind: p.kind, ...(p.change ? { change: p.change } : {}), ...(p.problem ? { problem: p.problem } : {}), checks: p.queries.map((q) => q.check) })),
      // the fields it sets or changes besides panels and variables, by name (their values are on the card)
      fields: plan.fields.map((f) => (f.change ? `${f.field} (${f.change})` : f.field)),
      ...(unanswered.length ? { variables: unanswered.map((v) => ({ name: v.name, check: v.check, ...(v.truncated ? { values: `more than ${v.values}` } : {}), ...(v.message ? { message: v.message } : {}) })) } : {}),
      ...(plan.report ? { conversion: { panels: plan.report.panels, ...plan.report.counts } } : {}),
      ...(plan.templates.length ? { templates: plan.templates.map((x) => x.id) } : {}),
      ...(plan.shortened.length ? { shortened: plan.shortened.map((s) => `${s.store}: the last ${spanText(s.read_seconds)} of ${spanText(s.time_seconds)}`) } : {}),
    },
  }
}
