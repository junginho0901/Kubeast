// The module's writes and lookups as the screens run them, each ending in one outcome the screen words: a save (the
// service's check of the document first, then a create or an update at the version it was read at), a restore of a
// kept version, the preview and the import of a Grafana dashboard, and an export. The service answers a refusal with
// its reason (detail) and a document it cannot take with the problems at their paths.

import type { EditAccess } from './access'
import type { dashboardsApi } from './api'
import type { Dashboard, DashboardEnvelope, ExportFormat, ImportAnswer, ImportBody, ImportByNumberBody, ImportInput, ImportPreview, Problem, Visibility } from './model'
import { asLinks } from './libraryPanels'
import { errorText } from './variableState'

type Api = typeof dashboardsApi

export interface Failure {
  status?: number
  // the service's code for a refusal that is more than its status (dashboard_locked is a 409)
  code?: string
  reason: string
  problems?: Problem[]
}

export function failureOf(err: unknown): Failure {
  const e = err as { response?: { status?: number; data?: { problems?: unknown; code?: unknown } } }
  const problems = e?.response?.data?.problems
  const code = e?.response?.data?.code
  return { status: e?.response?.status, ...(typeof code === 'string' ? { code } : {}), reason: errorText(err), ...(Array.isArray(problems) ? { problems: problems as Problem[] } : {}) }
}

/** Refused because the dashboard is "view only" for this person. */
export const refusedViewOnlyBy = (err: unknown): boolean => failureOf(err).code === DASHBOARD_VIEW_ONLY

/** Why a write was refused: the problems at their paths when the service names them, else its reason. */
export function reasonOf(err: unknown): string {
  const f = failureOf(err)
  return f.problems?.length ? f.problems.map((p) => (p.path ? `${p.path}: ${p.message}` : p.message)).join('; ') : f.reason
}

// ---- save ----

/** The code of the 409 a locked dashboard answers a write with. */
export const DASHBOARD_LOCKED = 'dashboard_locked'
/** The code of the 409 a dashboard kept from files answers a change with. */
export const DASHBOARD_PROVISIONED = 'dashboard_provisioned'
/** The code of a save that would show a dashboard to more people: 409 asks its owner, 403 refuses. */
export const DASHBOARD_WIDENS = 'dashboard_widens'
/** The code of the 403 a "view only" dashboard answers another's write with. */
export const DASHBOARD_VIEW_ONLY = 'dashboard_view_only'

export type SaveOutcome =
  | { kind: 'saved'; envelope: DashboardEnvelope }
  | { kind: 'invalid'; problems: Problem[] }
  // another save came in between: the version the dashboard is at now
  | { kind: 'conflict'; reason: string; current?: number }
  | { kind: 'refused' | 'nameTaken' | 'tooLarge' | 'failed'; reason: string; locked?: boolean; viewOnly?: boolean }
  // the save would show it to more people: the owner is asked, then it goes again with confirmWiden
  | { kind: 'widens'; reason: string }

export interface SaveRequest {
  // the dashboard's id for an update; none creates it
  id?: string
  dashboard: Dashboard
  visibility?: Visibility
  // with visibility team: the teams to share with
  teams?: number[]
  // named only when the person changed it: a server without "view only" refuses a field it does not know
  editAccess?: EditAccess
  confirmWiden?: boolean
  message?: string
  // a create only (an update names none): the hours the new dashboard lasts
  expiresInHours?: number
}

/**
 * A save: the service's check first, which is a read and leaves no audit row, so a document it would refuse is not a
 * failed write in the audit log; then the write. A check that cannot be asked (no read anywhere) leaves the answer to
 * the write.
 */
export async function saveDashboard(api: Pick<Api, 'validate' | 'create' | 'update'>, req: SaveRequest): Promise<SaveOutcome> {
  // a linked panel goes as its link: what a read filled in from the library is not the dashboard's to send back
  const dashboard = asLinks(req.dashboard)
  try {
    const check = await api.validate(dashboard)
    if (!check.valid) return { kind: 'invalid', problems: check.problems }
  } catch {
    // the write answers for itself
  }
  const body = {
    dashboard, ...(req.visibility ? { visibility: req.visibility } : {}), ...(req.visibility === 'team' && req.teams ? { teams: req.teams } : {}), ...(req.message?.trim() ? { message: req.message.trim() } : {}),
    ...(req.editAccess ? { edit_access: req.editAccess } : {}),
    ...(req.id && req.confirmWiden ? { confirm_widen: true } : {}),
    ...(!req.id && req.expiresInHours ? { expires_in_hours: req.expiresInHours } : {}),
  }
  try {
    const envelope = req.id ? await api.update(req.id, body) : await api.create(body)
    return { kind: 'saved', envelope }
  } catch (err) {
    const f = failureOf(err)
    if (f.status === 400 && f.problems) return { kind: 'invalid', problems: f.problems }
    if (f.code === DASHBOARD_LOCKED) return { kind: 'refused', reason: f.reason, locked: true }
    if (f.code === DASHBOARD_PROVISIONED) return { kind: 'refused', reason: f.reason }
    if (f.code === DASHBOARD_VIEW_ONLY) return { kind: 'refused', reason: f.reason, viewOnly: true }
    if (f.status === 409 && f.code === DASHBOARD_WIDENS) return { kind: 'widens', reason: f.reason }
    if (f.status === 409) {
      const at = /is at version (\d+)/.exec(f.reason)
      return at ? { kind: 'conflict', reason: f.reason, current: Number(at[1]) } : { kind: 'nameTaken', reason: f.reason }
    }
    if (f.status === 403 || f.status === 404) return { kind: 'refused', reason: f.reason }
    if (f.status === 413) return { kind: 'tooLarge', reason: f.reason }
    return { kind: 'failed', reason: f.reason }
  }
}

// ---- restore ----

export type RestoreOutcome =
  | { kind: 'restored'; envelope: DashboardEnvelope; from: number }
  // the version is no longer kept, or the dashboard is gone
  | { kind: 'missing' | 'refused' | 'conflict' | 'failed'; reason: string; locked?: boolean; viewOnly?: boolean }

export const MAX_MESSAGE = 255

/** A kept version saved again as the newest one; the version note is the person's or "Restored version N". */
export async function restoreVersion(api: Pick<Api, 'restore'>, id: string, version: number, message?: string): Promise<RestoreOutcome> {
  try {
    const envelope = await api.restore(id, version, message?.trim() || undefined)
    return { kind: 'restored', envelope, from: version }
  } catch (err) {
    const f = failureOf(err)
    if (f.status === 404) return { kind: 'missing', reason: f.reason }
    if (f.code === DASHBOARD_VIEW_ONLY) return { kind: 'refused', reason: f.reason, viewOnly: true }
    if (f.status === 403 || f.code === DASHBOARD_PROVISIONED) return { kind: 'refused', reason: f.reason }
    if (f.code === DASHBOARD_LOCKED) return { kind: 'refused', reason: f.reason, locked: true }
    if (f.status === 409) return { kind: 'conflict', reason: f.reason }
    return { kind: 'failed', reason: reasonOf(err) }
  }
}

// ---- import ----

// The most an import's body may hold (the service's MaxImportBytes): the Grafana JSON and the fields around it.
export const MAX_IMPORT_BYTES = 1 << 20

export type ReadGrafana = { ok: true; value: unknown } | { ok: false; problem: 'empty' | 'notJson' | 'notObject'; detail?: string }

/** The pasted or chosen file's text as JSON: the service takes the document as Grafana exported it. */
export function readGrafana(text: string): ReadGrafana {
  if (!text.trim()) return { ok: false, problem: 'empty' }
  try {
    const value = JSON.parse(text) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, problem: 'notObject' }
    return { ok: true, value }
  } catch (err) {
    return { ok: false, problem: 'notJson', detail: err instanceof Error ? err.message : String(err) }
  }
}

export interface ImportFields {
  name: string
  folder: string
  cluster: string
  visibility: 'private' | 'shared'
  message: string
}

/**
 * The cluster an import goes to until the person picks one: the cluster chosen in the console, which their write on
 * that cluster is enough for, else "*" (picked on the dashboard, which asks write on every cluster). A console cluster
 * the list of their clusters does not hold, once read, is not offered.
 */
export function importCluster(picked: string, consoleCluster: string, clusters?: readonly { id: string }[]): string {
  if (picked) return picked
  if (!consoleCluster || (clusters && clusters.length > 0 && !clusters.some((c) => c.id === consoleCluster))) return '*'
  return consoleCluster
}

/** The import's body: a field left empty is the service's default (a name from the title, "*", the message). */
export function importBody(grafana: unknown, f: ImportFields, inputs?: Record<string, string>): ImportBody {
  const body: ImportBody = { grafana, visibility: f.visibility }
  if (inputs && Object.keys(inputs).length > 0) body.inputs = inputs
  if (f.name.trim()) body.name = f.name.trim()
  if (f.folder.trim()) body.folder = f.folder.trim()
  if (f.cluster && f.cluster !== '*') body.cluster = f.cluster
  if (f.message.trim()) body.message = f.message.trim()
  return body
}

/** The body's size as it goes out (UTF-8 JSON). */
export function bodyBytes(body: unknown): number {
  return new TextEncoder().encode(JSON.stringify(body)).length
}

export type PreviewOutcome =
  | { kind: 'preview'; preview: ImportPreview }
  // the service has no preview route: the report comes with the import
  | { kind: 'noPreview' }
  | { kind: 'refused' | 'tooLarge' | 'failed'; reason: string }

export async function previewImport(api: Pick<Api, 'importPreview'>, body: ImportBody): Promise<PreviewOutcome> {
  try {
    return { kind: 'preview', preview: await api.importPreview(body) }
  } catch (err) {
    const f = failureOf(err)
    if (f.status === 404 || f.status === 405) return { kind: 'noPreview' }
    if (f.status === 403) return { kind: 'refused', reason: f.reason }
    if (f.status === 413) return { kind: 'tooLarge', reason: f.reason }
    return { kind: 'failed', reason: f.reason }
  }
}

export type ImportOutcome =
  | { kind: 'imported'; answer: ImportAnswer }
  | { kind: 'invalid'; problems: Problem[] }
  | { kind: 'refused' | 'nameTaken' | 'tooLarge' | 'failed'; reason: string }

export async function runImport(api: Pick<Api, 'import'>, body: ImportBody): Promise<ImportOutcome> {
  try {
    return { kind: 'imported', answer: await api.import(body) }
  } catch (err) {
    const f = failureOf(err)
    if (f.status === 400 && f.problems) return { kind: 'invalid', problems: f.problems }
    if (f.status === 403) return { kind: 'refused', reason: f.reason }
    if (f.status === 409) return { kind: 'nameTaken', reason: f.reason }
    if (f.status === 413) return { kind: 'tooLarge', reason: f.reason }
    return { kind: 'failed', reason: f.reason }
  }
}

/** What the boxes of a file's values show: the person's own edit, else what the service put in. */
export function inputValue(input: ImportInput, edited: Record<string, string>): string {
  return Object.hasOwn(edited, input.name) ? edited[input.name] : input.value
}

/** How many boxes there are and how many of them hold no value that a panel uses (the chat is told these two numbers, never the values). */
export function inputCounts(inputs: readonly ImportInput[], edited: Record<string, string>): { asked: number; empty: number } {
  return { asked: inputs.length, empty: inputs.filter((i) => i.used && inputValue(i, edited) === '').length }
}

/** The body of an import by number: the same fields around the number as importBody puts around the JSON. */
export function importByNumberBody(id: number, f: ImportFields): ImportByNumberBody {
  const { grafana: _none, ...rest } = importBody(null, f)
  return { gnet_id: id, ...rest }
}

/** The dashboard number of grafana.com a person typed: a whole number from 1 to 99999999, as the service takes it; null when it is none (a URL, a name, a sign, a fraction). */
export function gnetId(text: string): number | null {
  const t = text.trim()
  if (!/^[0-9]{1,8}$/.test(t)) return null
  const n = Number(t)
  return n >= 1 ? n : null
}

/** The import by number: the service reads grafana.com once, as the person presses the button. */
export async function runImportByNumber(api: Pick<Api, 'importGrafanaCom'>, body: ImportByNumberBody): Promise<ImportOutcome> {
  try {
    return { kind: 'imported', answer: await api.importGrafanaCom(body) }
  } catch (err) {
    const f = failureOf(err)
    if (f.status === 400 && f.problems) return { kind: 'invalid', problems: f.problems }
    if (f.status === 403) return { kind: 'refused', reason: f.reason }
    if (f.status === 409) return { kind: 'nameTaken', reason: f.reason }
    if (f.status === 413) return { kind: 'tooLarge', reason: f.reason }
    return { kind: 'failed', reason: f.reason }
  }
}

// ---- export ----

/** The file an export is saved as: the dashboard's name, with the format after it unless it is the classic one. */
export function exportFileName(name: string, format: ExportFormat): string {
  return `${name || 'dashboard'}${format === 'classic' ? '' : `-${format}`}.json`
}

/** The exported Grafana JSON as text, indented as Grafana's own export writes it. */
export function exportText(grafana: unknown): string {
  return JSON.stringify(grafana, null, 2)
}
