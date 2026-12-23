// Editing what Grafana 13's layouts add to a dashboard from the screen: a row turned into a tab, an auto grid (of the
// panels above the first row or of a row or tab), show rules (of a panel, row or tab) and a section's own variables.
// Every function takes the spec and answers a new one; the checks are the dashboards service's (validate.go), so a form
// that passes here is not refused there.

import type { AutoGrid, ShowCondition, ShowRule, Spec, Variable } from '../model'
import { conditionPattern, durationMs } from '../structure'

export const SECTION_VARIABLES_MAX = 8
export const SHOW_CONDITIONS_MAX = 10
export const AUTO_COLUMNS_MAX = 12
export const AUTO_PIXELS_MAX = 4000

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/** The names of every variable of a dashboard: its own and its sections'. */
export function variableNames(spec: Spec): string[] {
  return [...(spec.variables ?? []).map((v) => v.name), ...(spec.layout.rows ?? []).flatMap((r) => (r.variables ?? []).map((v) => v.name))]
}

export function blankCondition(kind: string, names: string[]): ShowCondition {
  if (kind === 'timeRangeSize') return { kind, value: '6h' }
  if (kind === 'data') return { kind, hasData: true }
  return { kind: 'variable', variable: names[0] ?? '', operator: 'equals', value: '' }
}

export function blankRule(names: string[]): ShowRule {
  return { visibility: 'show', match: 'and', conditions: [blankCondition(names.length > 0 ? 'variable' : 'timeRangeSize', names)] }
}

export type RuleCode = 'none' | 'tooMany' | 'variable' | 'duration' | 'pattern'
export interface RuleProblem {
  // the condition's place, or -1 for the rule
  at: number
  code: RuleCode
}

/** What the service would refuse in a rule. */
export function ruleProblems(rule: ShowRule, names: string[]): RuleProblem[] {
  const out: RuleProblem[] = []
  if (rule.conditions.length === 0) out.push({ at: -1, code: 'none' })
  if (rule.conditions.length > SHOW_CONDITIONS_MAX) out.push({ at: -1, code: 'tooMany' })
  rule.conditions.forEach((c, at) => {
    if (c.kind === 'variable') {
      if (!c.variable || !names.includes(c.variable)) out.push({ at, code: 'variable' })
      if ((c.operator === 'matches' || c.operator === 'notMatches') && conditionPattern(c.value ?? '') === null) out.push({ at, code: 'pattern' })
    } else if (c.kind === 'timeRangeSize') {
      if (durationMs(c.value) === null) out.push({ at, code: 'duration' })
    }
  })
  return out
}

export type AutoCode = 'columns' | 'width' | 'height'
/** What the service would refuse in an auto grid's settings. */
export function autoProblems(a: AutoGrid): AutoCode[] {
  const out: AutoCode[] = []
  if (a.maxColumns !== undefined && (!Number.isInteger(a.maxColumns) || a.maxColumns < 1 || a.maxColumns > AUTO_COLUMNS_MAX)) out.push('columns')
  if (a.columnWidthMode === 'custom' && !(Number.isInteger(a.columnWidth) && (a.columnWidth ?? 0) > 0 && (a.columnWidth ?? 0) <= AUTO_PIXELS_MAX)) out.push('width')
  if (a.rowHeightMode === 'custom' && !(Number.isInteger(a.rowHeight) && (a.rowHeight ?? 0) > 0 && (a.rowHeight ?? 0) <= AUTO_PIXELS_MAX)) out.push('height')
  return out
}

/** Grafana's defaults: the settings a new auto grid starts from (3 columns, standard widths and heights). */
export const newAutoGrid = (): AutoGrid => ({ maxColumns: 3, columnWidthMode: 'standard', rowHeightMode: 'standard' })

function withRow(spec: Spec, index: number, change: (row: NonNullable<Spec['layout']['rows']>[number]) => void): Spec {
  const next = clone(spec)
  const row = next.layout.rows?.[index]
  if (row) change(row)
  return next
}

/** The panels above the first row in an auto grid, or in the 24-column grid again (undefined). */
export function setTopAuto(spec: Spec, auto: AutoGrid | undefined): Spec {
  const next = clone(spec)
  if (auto) next.layout.auto = auto
  else delete next.layout.auto
  return next
}

export const setRowAuto = (spec: Spec, index: number, auto: AutoGrid | undefined): Spec => withRow(spec, index, (r) => {
  if (auto) r.auto = auto
  else delete r.auto
})

export const setRowTab = (spec: Spec, index: number, tab: boolean): Spec => withRow(spec, index, (r) => {
  if (tab) r.tab = true
  else delete r.tab
})

export const setRowShow = (spec: Spec, index: number, show: ShowRule | undefined): Spec => withRow(spec, index, (r) => {
  if (show) r.show = show
  else delete r.show
})

export const QUESTIONS_MAX = 5
export const QUESTION_CHARS_MAX = 200

/** The author's questions of the dashboard, as typed: they are trimmed when the draft is applied (cleanQuestions). */
export function setQuestions(spec: Spec, questions: string[]): Spec {
  const next = clone(spec)
  if (questions.length > 0) next.questions = questions
  else delete next.questions
  return next
}

export const setRowQuestions = (spec: Spec, index: number, questions: string[]): Spec => withRow(spec, index, (r) => {
  if (questions.length > 0) r.questions = questions
  else delete r.questions
})

// the joiners of scripts and emoji, the emoji variation selectors and the signs written before Arabic numbers stay
const keptInvisible = (c: string): boolean => {
  const n = c.codePointAt(0) ?? 0
  return n === 0x200c || n === 0x200d || (n >= 0xfe00 && n <= 0xfe0f) || (n >= 0x600 && n <= 0x605) || [0x6dd, 0x70f, 0x890, 0x891, 0x8e2].includes(n)
}

/** The spec with every question as the service takes it: one line, trimmed, the empty ones left out. */
export function cleanQuestions(spec: Spec): Spec {
  const next = clone(spec)
  const clean = (at: { questions?: string[] }) => {
    // what a reader of the chip cannot see is taken out, as the service refuses it
    const kept = (at.questions ?? []).map((q) => q.replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/[\p{Cf}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}]/gu, (c) => (keptInvisible(c) ? c : '')).trim()).filter((q) => /[^\p{Z}\p{Cf}\p{M}]/u.test(q) && /[^\p{Default_Ignorable_Code_Point}\p{Z}\p{M}]/u.test(q))
    if (kept.length > 0) at.questions = kept
    else delete at.questions
  }
  clean(next)
  next.layout.rows?.forEach(clean)
  return next
}

export const setRowVariables = (spec: Spec, index: number, variables: Variable[]): Spec => withRow(spec, index, (r) => {
  if (variables.length > 0) r.variables = variables
  else delete r.variables
})

export function setPanelShow(spec: Spec, key: string, show: ShowRule | undefined): Spec {
  const next = clone(spec)
  const panel = next.panels[key]
  if (!panel) return next
  if (show) panel.show = show
  else delete panel.show
  return next
}

/** Every problem of the structure the service would refuse, as a path and a code, so the form opens the place. */
export function structureProblems(spec: Spec): Array<{ path: string; code: string }> {
  const names = variableNames(spec)
  const out: Array<{ path: string; code: string }> = []
  const rule = (path: string, r: ShowRule | undefined) => {
    if (r) for (const p of ruleProblems(r, names)) out.push({ path: `${path}${p.at >= 0 ? `.${p.at}` : ''}`, code: p.code })
  }
  // a variable's name is one name on the address (var-<name>): the dashboard's and the sections' do not repeat
  names.forEach((n, i) => { if (names.indexOf(n) !== i) out.push({ path: `variables.${n}`, code: 'taken' }) })
  if (spec.layout.auto) for (const c of autoProblems(spec.layout.auto)) out.push({ path: 'top.auto', code: c })
  ;(spec.layout.rows ?? []).forEach((row, i) => {
    if (row.auto) for (const c of autoProblems(row.auto)) out.push({ path: `row.${i}.auto`, code: c })
    rule(`row.${i}.show`, row.show)
    if ((row.variables?.length ?? 0) > SECTION_VARIABLES_MAX) out.push({ path: `row.${i}.variables`, code: 'tooMany' })
  })
  for (const [key, p] of Object.entries(spec.panels)) rule(`panel.${key}.show`, p.show)
  return out
}
