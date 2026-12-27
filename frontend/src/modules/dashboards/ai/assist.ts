// The panel editor's AI help, the screen's side (S3 3-2 to 3-6): the actions this screen registers, the check each
// action passes again here before it touches the draft (the server checked it too), what changed in words, and the
// request a button press sends. Pure: the hook (useAssist) and the parts (AssistParts) draw it.
//
// An action fills the draft only: the panel in the editor, its place, the preview's time range. Nothing here saves; a
// dashboard is saved by the person's Save or a chat approval card. One undo takes the whole batch back.

import type { PanelForm, PlaceForm, TransformRow } from '../edit/draft'
import { overrideOf, overrideRows } from '../edit/overrides'
import { isExpression, isExpressionTarget } from '../expressions'
import { AI_MAX_STEPS, patternTooCostly, summaryOf, withAppliesTo } from '../edit/transforms/transformEdit'
import { RUN_TRANSFORMS } from '../transforms'
import type { QueryStore } from '../explore/completion'
import { CHECK_LANG, checkLoaded, type QueryProblem } from '../explore/queryCheck'
import { DRAWN_KINDS, type Override, type Panel, type Query } from '../model'
import { sloOptions } from '../panels/slo'
import { resolveRange } from '../timeRange'

export type ActionId = 'set_query' | 'set_kind' | 'apply_suggestion' | 'set_unit' | 'set_thresholds' | 'set_time_range' | 'set_size' | 'set_transforms' | 'add_filter' | 'set_variable'
  | 'set_series_axis' | 'set_draw_options' | 'set_expression' | 'draft_variable'

// What this screen registers (C3): the model is offered these and no others, and an action outside this list is refused here
export const REGISTERED: readonly ActionId[] = ['set_query', 'set_kind', 'apply_suggestion', 'set_unit', 'set_thresholds', 'set_time_range', 'set_size', 'set_transforms', 'add_filter', 'set_variable',
  'set_series_axis', 'set_draw_options', 'set_expression', 'draft_variable']

// The two actions of the dashboard's view (viewActions.ts): the editor's tasks are never offered them and its draft refuses them
export const VIEW_ACTIONS: readonly ActionId[] = ['add_filter', 'set_variable']

// The action of the variable form (variableDraft.ts): the panel editor's tasks are never offered it and its draft refuses it
export const VARIABLE_ACTIONS: readonly ActionId[] = ['draft_variable']

export type Task = 'fix_query' | 'write_query' | 'adjust' | 'explain_panel' | 'write_transform' | 'explain_transform' | 'adjust_view' | 'draft_variable'

// The one-button tasks that answer a piece of text over a small note (askNote.ts): they take no action and change no draft
export type NoteTask = 'explain_more' | 'suggest_title' | 'explain_log_line' | 'summarize_patterns' | 'compare_traces' | 'suggest_annotation' | 'suggest_cost' | 'draft_recording_rule'

// The most a proposal's transformations may hold: each step's options, and all of them
export const MAX_STEP_JSON = 4096
export const MAX_STEPS_JSON = 16384

// A panel's queries are tried with the AI's proposals this many times (the dashboard builder's rule), then the person writes it
export const MAX_QUERY_TRIES = 3

export interface ScreenAction {
  id: ActionId
  args: Record<string, unknown>
}

export interface EditorDraft {
  form: PanelForm
  place: PlaceForm
  // the preview's time range (not saved with the panel)
  time: { from: string; to: string }
}

// One changed field, in words: key is what the editor marks (query:A, kind, unit, thresholds, size, time)
export interface Change {
  key: string
  before: string
  after: string
}

export interface Applied {
  draft: EditorDraft
  changes: Change[]
  // the actions this screen did not apply, with why (it is the second check: the server dropped what it could)
  // `detail` is the first syntax problem of a query refused as `query_syntax`
  refused: { id: string; reason: string; detail?: QueryProblem }[]
}

const TIME = /^(now([-+]\d{1,4}[smhdwMy])?(\/[dwMy])?|\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d))$/
// the longest preview range an action may set (the server holds the same: screen_assist.MAX_RANGE_SECONDS)
const MAX_RANGE_MS = 31 * 86_400_000
export const PLACEHOLDER = /<REDACTED:[^>]*>|<(EMAIL|PHONE|RRN|CARD)_\d+>/
const AI_KINDS: readonly string[] = DRAWN_KINDS.filter((k) => k !== 'text')

const stepsText = (steps: PanelForm['steps']) => steps.map((s) => (s.value === '' ? s.color : `${s.value}:${s.color}`)).join(' · ')

/** The field an action sets, as the editor marks it (query:A, kind, unit, thresholds, size, time). */
export function keyOf(action: ScreenAction): string {
  switch (action.id) {
    case 'set_query': return `query:${String(action.args.ref_id)}`
    case 'set_kind':
    case 'apply_suggestion': return 'kind'
    case 'set_unit': return 'unit'
    case 'set_thresholds': return 'thresholds'
    case 'set_time_range': return 'time'
    case 'set_transforms': return 'transforms'
    case 'set_series_axis': return 'overrides'
    case 'set_draw_options': return 'draw'
    case 'set_expression': return `expr:${String(action.args.ref_id)}`
    default: return 'size'
  }
}

// What a draw option of an action is called in the panel's custom settings (the editor's option table, draw.*)
const DRAW_KEYS: Record<string, string> = { draw_style: 'drawStyle', line_interpolation: 'lineInterpolation', line_width: 'lineWidth', fill_opacity: 'fillOpacity', show_points: 'showPoints' }
const DRAW_CHOICES: Record<string, readonly string[]> = { draw_style: ['line', 'bars', 'points'], line_interpolation: ['linear', 'smooth', 'stepBefore', 'stepAfter'], show_points: ['auto', 'always', 'never'], stacking: ['none', 'normal', 'percent'] }
// ASCII letters, digits and white space only, as the server's (screen_assist._MATH_TEXT) are
const MATH_TEXT = /^[A-Za-z0-9_ \t\r\n${}.+\-*/%()<>=!&|,]{1,500}$/
const mathStore = (q: Query): string => (isExpressionTarget(q) ? `__expr_${String((q.ext as { type?: unknown } | undefined)?.type ?? 'other').slice(0, 9)}` : '')
const MATH_REF = /\$(?:\{([^}]+)\}|([A-Za-z_]\w*))/g
const REF_ID = /^[A-Za-z][A-Za-z0-9_]{0,15}$/
const axisOf = (rows: PanelForm['overrides'], series: string): string => {
  const row = rows.find((r) => r.kind === 'byName' && r.value === series)
  return row ? String(overrideOf(row).set['custom.axisPlacement'] ?? '') : ''
}
// the custom settings set_draw_options writes
const DRAW_FIELDS = ['drawStyle', 'lineInterpolation', 'lineWidth', 'fillOpacity', 'showPoints', 'stacking']

/** `rows` with the axis of each series by name as `from` has it: an axis the AI set goes back, and a row that held only that axis is taken out. */
function withAxes(rows: PanelForm['overrides'], from: PanelForm['overrides']): PanelForm['overrides'] {
  const out: PanelForm['overrides'] = []
  for (const row of rows) {
    if (row.kind !== 'byName') { out.push(row); continue }
    const want = axisOf(from, row.value)
    const ov = overrideOf(row)
    if (String(ov.set['custom.axisPlacement'] ?? '') === want) { out.push(row); continue }
    const set = { ...ov.set }
    if (want) set['custom.axisPlacement'] = want
    else delete set['custom.axisPlacement']
    if (Object.keys(set).length > 0) out.push(overrideRows([{ ...ov, set }])[0])
  }
  return out
}

// What a key stands for in a draft, as text: two drafts with one text there have the same field.
function slice(d: EditorDraft, key: string): string {
  const f = d.form
  if (key.startsWith('query:')) return JSON.stringify(f.queries.find((q) => q.refId === key.slice(6))?.expr ?? null)
  switch (key) {
    case 'kind': return f.kind
    case 'unit': return f.unit
    case 'thresholds': return JSON.stringify([f.thresholds, f.thresholds ? f.steps : null, f.colorMode])
    case 'time': return `${d.time.from}|${d.time.to}`
    case 'transforms': return JSON.stringify(f.transforms)
    // only what the actions write: the axis of each series by name, and the draw settings (not the axis label or the rest of the custom settings)
    case 'overrides': return JSON.stringify(f.overrides.filter((r) => r.kind === 'byName').map((r) => [r.value, axisOf([r], r.value)]).filter((x) => x[1] !== ''))
    case 'draw': return JSON.stringify(DRAW_FIELDS.map((k) => f.custom[k] ?? null))
    default:
      // only a Math expression of the panel is this field: a query of a store is the key `query:<ref>`
      if (key.startsWith('expr:')) { const q = f.queries.find((x) => x.refId === key.slice(5)); return JSON.stringify(q && isExpression(q) ? q : null) }
      return `${d.place.w}×${d.place.h}`
  }
}

/** The fields (by key) in which two drafts differ. */
export function changedKeys(a: EditorDraft, b: EditorDraft): Set<string> {
  const refs = [...new Set([...a.form.queries, ...b.form.queries].map((q) => q.refId))]
  const keys = ['kind', 'unit', 'thresholds', 'time', 'size', 'transforms', 'overrides', 'draw', ...refs.map((r) => `query:${r}`), ...refs.map((r) => `expr:${r}`)]
  return new Set(keys.filter((k) => slice(a, k) !== slice(b, k)))
}

/** `base` with the fields named by `keys` taken from `from`: the AI's undo puts back its own fields and leaves every other. */
export function withKeys(base: EditorDraft, from: EditorDraft, keys: Iterable<string>): EditorDraft {
  let d = base
  for (const key of keys) {
    if (key.startsWith('query:')) {
      const expr = from.form.queries.find((q) => q.refId === key.slice(6))?.expr
      if (expr === undefined) continue
      d = { ...d, form: { ...d.form, queries: d.form.queries.map((q) => (q.refId === key.slice(6) ? { ...q, expr } : q)) } }
    } else if (key === 'kind') d = { ...d, form: { ...d.form, kind: from.form.kind } }
    else if (key === 'unit') d = { ...d, form: { ...d.form, unit: from.form.unit } }
    else if (key === 'thresholds') d = { ...d, form: { ...d.form, thresholds: from.form.thresholds, steps: from.form.steps, colorMode: from.form.colorMode } }
    else if (key === 'transforms') d = { ...d, form: { ...d.form, transforms: from.form.transforms } }
    else if (key === 'overrides') d = { ...d, form: { ...d.form, overrides: withAxes(d.form.overrides, from.form.overrides) } }
    else if (key === 'draw') {
      // the draw settings go back as they were; the axis label and every other custom setting stay as they are now
      const custom: Record<string, unknown> = { ...d.form.custom }
      for (const k of DRAW_FIELDS) {
        if (k in from.form.custom) custom[k] = from.form.custom[k]
        else delete custom[k]
      }
      d = { ...d, form: { ...d.form, custom } }
    }
    else if (key.startsWith('expr:')) {
      // an expression the AI added is taken out again, one it changed goes back as it was
      const ref = key.slice(5)
      const was = from.form.queries.find((q) => q.refId === ref)
      const has = d.form.queries.some((q) => q.refId === ref)
      const queries = was ? (has ? d.form.queries.map((q) => (q.refId === ref ? was : q)) : [...d.form.queries, was]) : d.form.queries.filter((q) => q.refId !== ref)
      d = { ...d, form: { ...d.form, queries } }
    }
    else if (key === 'time') d = { ...d, time: from.time }
    else if (key === 'size') d = { ...d, place: { ...d.place, w: from.place.w, h: from.place.h } }
  }
  return d
}

/** The actions of an answer applied to a draft, in order; each is checked again, and one that fails leaves the draft as it was.
 *  `skip`: fields the person changed while the answer was awaited, which no action overwrites. */
export function applyActions(start: EditorDraft, actions: ScreenAction[], ctx: { suggested: string[]; skip?: ReadonlySet<string>; otherLanguage?: ReadonlySet<string> }): Applied {
  let draft = start
  const changes = new Map<string, Change>()
  const refused: Applied['refused'] = []
  const note = (key: string, before: string, after: string) => {
    // the first "before" of a key is kept across several actions, so one undo and one difference say it once
    const first = changes.get(key)
    changes.set(key, { key, before: first ? first.before : before, after })
  }
  for (const action of actions) {
    const a = action.args
    const refuse = (reason: string, detail?: QueryProblem) => refused.push(detail ? { id: action.id, reason, detail } : { id: action.id, reason })
    if (!REGISTERED.includes(action.id)) {
      refuse('not_registered')
      continue
    }
    if (VIEW_ACTIONS.includes(action.id)) {
      refuse('not_for_the_editor')
      continue
    }
    if (VARIABLE_ACTIONS.includes(action.id)) {
      refuse('not_for_the_editor')
      continue
    }
    if ('cluster' in a || 'cluster_id' in a) {
      refuse('names_a_cluster')
      continue
    }
    // a placeholder the model reads in place of a value must never be written where the value is (the server holds the same rule)
    if (JSON.stringify(a).match(PLACEHOLDER)) {
      refuse('holds_a_placeholder')
      continue
    }
    if (ctx.skip?.has(keyOf(action))) {
      refuse('edited_meanwhile')
      continue
    }
    const f = draft.form
    switch (action.id) {
      case 'set_query': {
        const at = f.queries.findIndex((q) => q.refId === a.ref_id)
        if (at < 0) { refuse('unknown_query'); break }
        if (typeof a.expr !== 'string' || a.expr.trim() === '') { refuse('bad_args'); break }
        // a proposal that does not parse is refused before it reaches the box; the parser is read only if already loaded, so nothing waits and nothing is sent
        if (ctx.otherLanguage?.has(String(a.ref_id))) { refuse('other_language'); break }
        // a query that names no store is a Prometheus one
        const store = isExpressionTarget(f.queries[at]) ? '' : f.queries[at].store || 'prometheus'
        const problems = store in CHECK_LANG ? checkLoaded(store as QueryStore, a.expr.trim()) : null
        if (problems?.length) { refuse('query_syntax', problems[0]); break }
        const before = f.queries[at].expr ?? ''
        draft = { ...draft, form: { ...f, queries: f.queries.map((q, i) => (i === at ? { ...q, expr: (a.expr as string).trim() } : q)) } }
        note(`query:${a.ref_id}`, before, (a.expr as string).trim())
        break
      }
      case 'set_kind':
      case 'apply_suggestion': {
        const kind = a.kind
        if (typeof kind !== 'string' || !AI_KINDS.includes(kind) || (action.id === 'apply_suggestion' && !ctx.suggested.includes(kind))) { refuse(action.id === 'apply_suggestion' ? 'not_suggested' : 'bad_args'); break }
        draft = { ...draft, form: { ...f, kind } }
        note('kind', f.kind, kind)
        break
      }
      case 'set_unit': {
        if (typeof a.unit !== 'string' || !/^[A-Za-z0-9µ%/ _.:()-]{1,40}$/.test(a.unit)) { refuse('bad_args'); break }
        draft = { ...draft, form: { ...f, unit: a.unit } }
        note('unit', f.unit, a.unit)
        break
      }
      case 'set_thresholds': {
        const steps = a.steps
        if (!Array.isArray(steps) || steps.length < 1 || steps.length > 8) { refuse('bad_args'); break }
        const rows: PanelForm['steps'] = []
        let last = -Infinity
        let ok = true
        steps.forEach((s, i) => {
          const row = s as { value?: unknown; color?: unknown }
          if (typeof row.color !== 'string' || !/^([a-z][a-z0-9-]{0,31}|#[0-9a-fA-F]{6})$/.test(row.color)) { ok = false; return }
          if (i === 0) { rows.push({ value: '', color: row.color }); return }
          if (typeof row.value !== 'number' || !Number.isFinite(row.value) || row.value <= last) { ok = false; return }
          last = row.value
          rows.push({ value: String(row.value), color: row.color })
        })
        if (!ok) { refuse('bad_args'); break }
        draft = { ...draft, form: { ...f, thresholds: true, colorMode: f.colorMode || 'thresholds', steps: rows } }
        note('thresholds', f.thresholds ? stepsText(f.steps) : '', stepsText(rows))
        break
      }
      case 'set_time_range': {
        if (typeof a.from !== 'string' || typeof a.to !== 'string' || !TIME.test(a.from) || !TIME.test(a.to)) { refuse('bad_args'); break }
        // it runs forward and is at most 31 days (the server holds the same)
        const range = resolveRange({ from: a.from, to: a.to }, Date.now())
        if (!range || range.toMs - range.fromMs > MAX_RANGE_MS) { refuse('bad_args'); break }
        note('time', `${draft.time.from} → ${draft.time.to}`, `${a.from} → ${a.to}`)
        draft = { ...draft, time: { from: a.from, to: a.to } }
        break
      }
      case 'set_transforms': {
        const list = a.transforms
        if (!Array.isArray(list) || list.length < 1 || list.length > AI_MAX_STEPS) { refuse('bad_args'); break }
        const refs = new Set(f.queries.map((q) => q.refId))
        const rows: TransformRow[] = []
        let reason = ''
        let total = 0
        for (const raw of list) {
          const s = raw as { id?: unknown; options?: unknown; disabled?: unknown; apply_to?: unknown }
          if (!s || typeof s !== 'object' || typeof s.id !== 'string') { reason = 'bad_args'; break }
          if (!RUN_TRANSFORMS.includes(s.id)) { reason = 'unknown_transform'; break }
          const options = s.options ?? {}
          if (!options || typeof options !== 'object' || Array.isArray(options)) { reason = 'bad_args'; break }
          const text = JSON.stringify(options)
          total += text.length
          if (text.length > MAX_STEP_JSON || total > MAX_STEPS_JSON) { reason = 'bad_args'; break }
          // a pattern the page's engine could take for a long time to run is never written into the draft
          if (patternTooCostly(s.id, options)) { reason = 'bad_args'; break }
          if (s.disabled !== undefined && typeof s.disabled !== 'boolean') { reason = 'bad_args'; break }
          if (s.apply_to !== undefined && (typeof s.apply_to !== 'string' || !refs.has(s.apply_to))) { reason = 'bad_args'; break }
          const row: TransformRow = { id: s.id, options: JSON.stringify(options, null, 2), disabled: s.disabled === true }
          rows.push(typeof s.apply_to === 'string' ? withAppliesTo(row, s.apply_to) : row)
        }
        if (reason) { refuse(reason); break }
        draft = { ...draft, form: { ...f, transforms: rows } }
        note('transforms', summaryOf(f.transforms), summaryOf(rows))
        break
      }
      case 'set_series_axis': {
        const series = typeof a.series === 'string' ? a.series.trim() : ''
        // eslint-disable-next-line no-control-regex
        if (f.kind !== 'timeseries' || series === '' || series.length > 200 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(series) || (a.side !== 'right' && a.side !== 'left')) { refuse('bad_args'); break }
        const at = f.overrides.findIndex((r) => r.kind === 'byName' && r.value === series)
        const base: Override = at >= 0 ? overrideOf(f.overrides[at]) : { matcher: { kind: 'byName', value: series }, set: {} }
        const row = overrideRows([{ ...base, set: { ...base.set, 'custom.axisPlacement': a.side } }])[0]
        draft = { ...draft, form: { ...f, overrides: at >= 0 ? f.overrides.map((r, i) => (i === at ? row : r)) : [...f.overrides, row] } }
        note('overrides', `${series}: ${axisOf(f.overrides, series) || 'auto'}`, `${series}: ${a.side}`)
        break
      }
      case 'set_draw_options': {
        const given = Object.keys(a)
        const known = [...Object.keys(DRAW_KEYS), 'stacking']
        if (f.kind !== 'timeseries' || given.length === 0 || given.some((k) => !known.includes(k))) { refuse('bad_args'); break }
        const next: Record<string, unknown> = { ...f.custom }
        let ok = true
        for (const k of given) {
          const v = a[k]
          if (k in DRAW_CHOICES) {
            if (typeof v !== 'string' || !DRAW_CHOICES[k].includes(v)) { ok = false; break }
            if (k === 'stacking') next.stacking = { ...((f.custom.stacking ?? {}) as object), mode: v }
            else next[DRAW_KEYS[k]] = v
          } else if (k === 'line_width') {
            if (typeof v !== 'number' || !Number.isFinite(v) || v < 1.5 || v > 2) { ok = false; break }
            next.lineWidth = v
          } else {
            if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 100) { ok = false; break }
            next.fillOpacity = v
          }
        }
        if (!ok) { refuse('bad_args'); break }
        draft = { ...draft, form: { ...f, custom: next } }
        note('draw', JSON.stringify(f.custom), JSON.stringify(next))
        break
      }
      case 'set_expression': {
        const ref = a.ref_id
        const text = typeof a.expression === 'string' ? a.expression.trim() : ''
        if (typeof ref !== 'string' || !REF_ID.test(ref) || !MATH_TEXT.test(text)) { refuse('bad_args'); break }
        const read = [...text.matchAll(MATH_REF)].map((m) => m[1] ?? m[2])
        if (read.length === 0 || read.includes(ref)) { refuse('bad_args'); break }
        if (read.some((r) => !f.queries.some((q) => q.refId === r))) { refuse('unknown_query'); break }
        const at = f.queries.findIndex((q) => q.refId === ref)
        // only an expression of the panel is changed: a query that reads a store is never taken over
        if (at >= 0 && !(isExpression(f.queries[at]) && (f.queries[at].ext as { type?: unknown }).type === 'math')) { refuse('bad_args'); break }
        const query: Query = at >= 0
          ? { ...f.queries[at], ext: { ...f.queries[at].ext, expression: text } }
          : { refId: ref, ext: { datasource: { type: '__expr__', uid: '__expr__' }, type: 'math', expression: text } }
        draft = { ...draft, form: { ...f, queries: at >= 0 ? f.queries.map((q, i) => (i === at ? query : q)) : [...f.queries, query] } }
        note(`expr:${ref}`, at >= 0 ? String((f.queries[at].ext as { expression?: unknown }).expression ?? '') : '', text)
        break
      }
      case 'set_size': {
        const w = a.w
        const h = a.h
        if (!Number.isInteger(w) || !Number.isInteger(h) || (w as number) < 1 || (w as number) > 24 || (h as number) < 1 || (h as number) > 40) { refuse('bad_args'); break }
        note('size', `${draft.place.w}×${draft.place.h}`, `${w}×${h}`)
        draft = { ...draft, place: { ...draft.place, w: String(w), h: String(h) } }
        break
      }
    }
  }
  return { draft, changes: [...changes.values()], refused }
}

/** What the AI changed in a panel that Apply carried to the dashboard, for the Save dialog: the fields of earlier Apply
 *  calls stay unless this editing changed the field (`touched`), where the AI's change of this one, if any, replaces them,
 *  and the first "before" of a field stays. The preview's time range is not saved with the panel, so it is left out. */
export function carryChanges(prior: Change[], now: Change[], touched: Iterable<string>): Change[] {
  const moved = new Set(touched)
  const out = new Map(prior.filter((c) => !moved.has(c.key)).map((c) => [c.key, c]))
  for (const c of now) if (c.key !== 'time') out.set(c.key, { ...c, before: out.get(c.key)?.before ?? c.before })
  return [...out.values()]
}

/** The fields the AI changed, when none: the set the parts that mark them get by default. */
export const NO_AI_CHANGES: ReadonlySet<string> = new Set()

/** The keys the editor marks for the query cards: letters of the queries the AI changed. */
export const changedQueryRefs = (changes: Change[]): string[] => changes.filter((c) => c.key.startsWith('query:')).map((c) => c.key.slice(6))

export type Ask = { field: 'namespace' | 'metric' | 'range' | 'kind'; question: string }

// A query held back for a name that is not in the cluster's list: as written, and with each name offered in place of its own
// `with` are the changes of the panel that came with the query (its unit, its kind), put in when the query is
export interface HeldQuery { ref_id: string; names: string[]; expr: string; choices: { name: string; expr: string }[]; with?: ScreenAction[] }

// A query that is put in and reads a name the box had already: `named` are the names the person's words hold instead,
// `unseen` says the kept name is not in the cluster's list
export interface KeptQuery { ref_id: string; names: string[]; named: string[]; unseen: boolean; choices: { name: string; expr: string }[] }

// a named namespace the query gives to another label: `was` as the answer wrote it, `expr` with the namespace label
export interface ElsewhereQuery { ref_id: string; name: string; label: string; was: string; expr: string }

export interface AssistAnswer {
  say: string
  actions: ScreenAction[]
  ask: Ask[]
  dropped: { id: string; reason: string }[]
  invalid?: boolean
  // the answer was cut at its length
  cut?: boolean
  tries: number
  // the queries held back for their namespace (screen_assist_scope.py)
  namespace_held?: HeldQuery[]
  // the queries put in with a name kept from the box, to tell the person of
  namespace_kept?: KeptQuery[]
  // offered when the query returned nothing
  namespace_elsewhere?: ElsewhereQuery[]
  // the names the query holds that a cut list could not check
  namespace_unchecked?: string[]
  // what the person looks for is in this other kind of store
  store?: 'metrics' | 'logs' | 'traces'
  summary?: ReadSummary
  // where each number of an explanation was read, as Explore addresses the server made (not the model); the model that answered; the provider's tokens
  evidence?: { ref_id?: string; store: string; query: string; path: string }[]
  model?: string
  usage?: { prompt_tokens?: number | null; completion_tokens?: number | null; cached_tokens?: number | null }
}

// What the server read for an explanation (the numbers it put in the model's hands), as it sends it
export interface ReadSeries { series: string; last: number; min: number; max: number; trend: string }
export interface ReadSummary {
  reads: number
  queries?: { ref_id: string; series_total: number; series: ReadSeries[]; series_not_told: number }[]
  // numbers the server worked out by code (an SLO panel's availability and budget), which the explanation starts from
  facts?: { name: string; value: number | string; unit: string }[]
  notes?: string[]
  not_read_other_store_or_hidden?: string[]
  not_read_over_the_limit?: string[]
}

/** The summary as lines the screen shows under an explanation: the numbers per query, what failed, and which queries were not read (and why). */
export function readLines(s: ReadSummary | undefined): { numbers: string[]; notes: string[]; limit: string[]; other: string[] } | null {
  if (!s) return null
  const numbers = (s.queries ?? []).map((q) => {
    const top = q.series.slice(0, 3).map((r) => `${r.series} ${r.last} (${r.min}–${r.max}, ${r.trend})`).join('; ')
    return `${q.ref_id}: ${q.series_total}${top ? ` · ${top}` : ''}`
  })
  return { numbers, notes: s.notes ?? [], limit: s.not_read_over_the_limit ?? [], other: s.not_read_other_store_or_hidden ?? [] }
}

// What the transformation tasks are told of the answer: each table's refId and the names and types of its fields (at most
// TABLES tables and FIELDS fields), and for one step its row counts and output fields. No cell value, no display name (a
// series name holds label values). A name the data could have made is sent as `field N` and counted in `masked_names`.
export interface InfoField { name: string; type: string }
export interface InfoTable { ref_id: string; fields: InfoField[]; masked_names?: number; cut?: boolean }
export interface TransformInfo {
  input: InfoTable[]
  step?: { at: number; rows_in: number; rows_out: number; fields: InfoField[]; masked_names?: number; cut?: boolean }
}
export const INFO_TABLES = 12
export const INFO_FIELDS = 50
// ai-service takes 16 KiB of json.dumps for each of transform_input and step; this is the console's own count (json.dumps
// writes a space after each , and :, so a fifth more at most)
export const INFO_JSON_MAX = 12_000

/** The tables with fields cut from the end of the longest until their JSON fits `max`; each table cut says `cut: true`. */
export function fitTables<T extends { fields: InfoField[]; cut?: boolean }>(tables: T[], max: number = INFO_JSON_MAX): T[] {
  const out = tables.map((t) => ({ ...t, fields: [...t.fields] }))
  while (JSON.stringify(out).length > max) {
    const longest = out.reduce((a, b) => (b.fields.length > a.fields.length ? b : a), out[0])
    if (!longest || longest.fields.length === 0) break
    longest.fields.pop()
    longest.cut = true
  }
  return out
}

export interface RequestInput {
  task: Task
  text: string
  panel: {
    kind: string
    title: string
    unit: string
    queries: { refId: string; store?: string; source?: string; expr?: string; hide?: boolean; ext?: Record<string, unknown> }[]
    thresholds: { value: string; color: string }[]
    suggested: string[]
    error: string
    empty: boolean
    shape?: Record<string, unknown>
    // what the check of the query's scrape targets found, per job (targetsNote.ts), for the fix task
    targets?: Record<string, unknown>[]
    // the panel's options as the form holds them (JSON text); an SLO panel's objective, service and expected codes go to the server from it
    options?: string
    // the panel's transformations and what they work on (names and types, never a value), for the two transformation tasks
    transforms?: { id: string; options: unknown; disabled: boolean; applyTo: string }[]
    transformInput?: TransformInfo['input']
    transformStep?: TransformInfo['step']
  }
  time: { from: string; to: string }
  window: { start: number; end: number; step: number } | null
  metrics: string[]
  // the label names of the query's metric (names the builder holds, never values)
  labels: string[]
  answers: Record<string, string>
  dashboardId: string
  tries: number
  lang: string
}

/** An SLO panel's settings (objective, service, expected codes) from its options text, as the panel reads them; settings, never a value. */
function sloSettings(options: string | undefined) {
  let parsed: unknown
  try { parsed = options ? JSON.parse(options) : {} } catch { parsed = {} }
  const o = sloOptions({ options: parsed && typeof parsed === 'object' ? parsed : {} } as unknown as Panel)
  // only the codes that apply (every target's and this service's), so the setting stays small however many targets the panel names
  const service = o.service.slice(0, 200)
  const expected: Record<string, string[]> = {}
  if (o.expected['*']) expected['*'] = o.expected['*'].slice(0, 50)
  if (service && service !== '*' && o.expected[service]) expected[service] = o.expected[service].slice(0, 50)
  return { objective: o.objective, service, expected }
}

/** The request body: names, queries and states, never a value read from a store. The cluster is the header's, never the body's. */
export function requestBody(i: RequestInput) {
  return {
    task: i.task,
    text: i.text.slice(0, 1000),
    panel: {
      kind: i.panel.kind, title: i.panel.title.slice(0, 200), unit: i.panel.unit,
      // a Math or Reduce expression of the panel goes with the store __expr_<type> and its text, so the model sees the formula it may change and which kind it is
      queries: i.panel.queries.slice(0, 12).map((q) => {
        const expression = mathStore(q as Query)
        return { ref_id: q.refId, store: expression || q.store || 'prometheus', expr: (expression ? String((q.ext as { expression?: unknown }).expression ?? '') : q.expr ?? '').slice(0, 4000), hidden: !!q.hide, ...(q.source && !expression ? { source: q.source.slice(0, 64) } : {}) }
      }),
      thresholds: i.panel.thresholds.slice(0, 8), suggested: i.panel.suggested.slice(0, 8), error: i.panel.error.slice(0, 600), empty: i.panel.empty,
      ...(i.panel.shape ? { shape: i.panel.shape } : {}),
      ...(i.task === 'fix_query' && i.panel.targets && i.panel.targets.length > 0 ? { targets: i.panel.targets.slice(0, 20) } : {}),
      ...(i.panel.kind === 'slo' ? { slo: sloSettings(i.panel.options) } : {}),
      ...(i.task === 'write_transform' || i.task === 'explain_transform' ? {
        transforms: (i.panel.transforms ?? []).slice(0, 16).map((t) => {
          const options = JSON.stringify(t.options ?? {}).length > MAX_STEP_JSON ? {} : t.options
          return { id: t.id, options, disabled: t.disabled, ...(t.applyTo ? { apply_to: t.applyTo } : {}) }
        }),
        transform_input: fitTables((i.panel.transformInput ?? []).slice(0, INFO_TABLES).map((x) => ({ ...x, fields: x.fields.slice(0, INFO_FIELDS) }))),
        ...(i.task === 'explain_transform' && i.panel.transformStep ? { step: fitTables([{ ...i.panel.transformStep, fields: i.panel.transformStep.fields.slice(0, INFO_FIELDS) }])[0] } : {}),
      } : {}),
    },
    // a panel whose queries were tried three times is offered no set_query, whatever the task; the transformations are set by their own task alone
    actions: i.task === 'explain_panel' || i.task === 'explain_transform' ? [] : i.task === 'write_transform' ? ['set_transforms'] : i.task === 'draft_variable' ? ['draft_variable'] : REGISTERED.filter((id) => id !== 'set_transforms' && !VIEW_ACTIONS.includes(id) && !VARIABLE_ACTIONS.includes(id) && (id !== 'set_query' || mayProposeQueries(i.tries))),
    time: i.time,
    ...(i.window ? { window: i.window } : {}),
    metrics: i.metrics.slice(0, 200),
    labels: i.labels.slice(0, 100),
    answers: i.answers,
    dashboard_id: i.dashboardId,
    tries: i.tries,
    lang: i.lang,
  }
}

/** Whether a press may ask for query proposals: the third applied proposal is the last. */
export const mayProposeQueries = (tries: number): boolean => tries < MAX_QUERY_TRIES
