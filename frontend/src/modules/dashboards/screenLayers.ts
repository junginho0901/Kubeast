// What the dashboards screens other than the list and the view tell the floating chat (useAIContext): a dashboard the
// view could not read (not found, refused, failed), the editor's draft, the version history and the Grafana import.
// Each says what its screen says in words and counts, never a panel's values; a failure carries the reason the screen
// shows. A list that is cut says so.

import type { AIContextInput } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'
import type { ImportReport, VersionRow } from './model'

// the most rows or titles told one by one (the layer's 8 KiB budget); the counts hold them all
const TOLD = 30

export type UnreadableState = 'not_found' | 'refused' | 'failed'

export const unreadableState = (status: number | undefined): UnreadableState => (status === 404 ? 'not_found' : status === 403 ? 'refused' : 'failed')

const UNREADABLE_WORDS: Record<UnreadableState, string> = {
  not_found: 'the dashboard was not found',
  refused: 'the dashboards service refused the read',
  failed: 'the dashboards service failed the read',
}

/** A dashboard of the view, the editor or the history that could not be read: why, as the screen says it. */
export function unreadableLayer(screen: 'dashboard' | 'dashboard_edit' | 'dashboard_history', id: string, state: UnreadableState, reason: string): AIContextInput {
  return {
    source: 'base',
    summary: `Dashboard ${id || '(none)'}: ${UNREADABLE_WORDS[state]}${state === 'not_found' ? '' : `: ${reason}`}`,
    data: { screen, dashboard_id: id, state, reason },
  }
}

/** The draft of an approval card that /dashboards/preview could not draw: not there any more, refused, or failed (with the server's reason), as the screen says it. */
export function previewLayer(approvalId: string, state: 'missing' | UnreadableState, reason: string): AIContextInput {
  const words = state === 'failed' || state === 'refused' ? `the draft could not be read: ${reason}` : 'the draft is not there any more (its card was replaced, or it is not a dashboard to save)'
  return { source: 'base', summary: `Dashboard draft preview ${approvalId || '(none)'}: ${words}`, data: { screen: 'dashboard_preview', approval_id: approvalId, state, ...(state === 'failed' || state === 'refused' ? { reason } : {}) } }
}

/** /dashboards/grafana/:uid when it stays on the page: the lookup failed (with the reason), found several to choose from, or none. */
export function grafanaLinkLayer(uid: string, state: 'choose' | 'not_found' | UnreadableState, reason: string, choices: number): AIContextInput {
  const words = state === 'choose' ? `${choices} dashboards have this uid: the person chooses one` : state === 'not_found' ? 'no dashboard for this link was found' : `the dashboards could not be looked up: ${reason}`
  return { source: 'base', summary: `Link to Grafana dashboard ${uid}: ${words}`, data: { screen: 'dashboard_grafana_link', uid, state, ...(state === 'failed' || state === 'refused' ? { reason } : {}), ...(state === 'choose' ? { choices } : {}) } }
}

/** A kept version of the history that could not be read, as its panel says it. */
export function versionUnreadableLayer(id: string, version: number, state: UnreadableState, reason: string): AIContextInput {
  const said = state === 'not_found' ? 'is no longer kept' : `could not be read: ${reason}`
  return { source: 'DashboardVersion', part: true, summary: `Version ${version} of dashboard ${id} ${said}`, data: { screen: 'dashboard_history_version', dashboard_id: id, version, state, reason } }
}

export interface EditShown {
  isNew: boolean
  id: string
  title: string
  cluster: string
  // the version the draft was read at; none for a new dashboard
  version?: number
  dirty: boolean
  tab: string
  panels: { title: string; kind: string }[]
  variables: number
  // the last save's answer, when there was one
  saved?: { kind: string; reason?: string; problems?: number }
  // why the editor offers no Save, as its note says: no write permission, or a grant limited to namespaces
  noSave?: 'no_write' | 'namespaces_only' | 'view_only'
  // reads the editor makes on opening that did not answer: the teams to share with, the temporary dashboard's limits
  unread?: { teams?: unknown; teamsRefresh?: unknown; temporary?: unknown; temporaryRefresh?: unknown }
}

export function editLayer(s: EditShown): AIContextInput {
  const name = s.title || '(untitled)'
  const where = s.isNew ? 'a new dashboard' : `dashboard ${name} (version ${s.version ?? 0})`
  const barred = s.noSave === 'no_write' ? ' · no permission to write dashboards, so no Save' : s.noSave === 'view_only' ? ' · view only for this person (only its owner or an administrator changes it), so no Save' : s.noSave ? ' · a grant limited to namespaces changes no dashboard, so no Save' : ''
  // named early: a reason below may be long, and the chat keeps the first 300 characters
  const named = (teams: unknown, temporary: unknown) => [teams ? 'teams' : '', temporary ? 'temporary dashboard limits' : ''].filter(Boolean).join(', ')
  const unread = named(s.unread?.teams, s.unread?.temporary)
  // an earlier answer is held where only reading again failed
  const stale = named(s.unread?.teamsRefresh, s.unread?.temporaryRefresh)
  const save = s.saved ? ` · last save: ${s.saved.kind}${s.saved.reason ? ` (${s.saved.reason})` : ''}` : ''
  return {
    source: 'base',
    summary: `Editing ${where} on ${s.cluster || 'no cluster'} · ${s.panels.length} panels, ${s.variables} variables · ${s.dirty ? 'unsaved changes' : 'no changes yet'}${unread ? ` · not read: ${unread}` : ''}${stale ? ` · not read again: ${stale}` : ''}${barred}${save}${s.unread?.teams ? ` · the teams could not be read: ${failureText(s.unread.teams)}` : ''}${s.unread?.teamsRefresh ? ` · the teams could not be read again: ${failureText(s.unread.teamsRefresh)}` : ''}${s.unread?.temporaryRefresh ? ` · the temporary dashboard limits could not be read again: ${failureText(s.unread.temporaryRefresh)}` : ''}${s.unread?.temporary ? ` · the temporary dashboard limits could not be read: ${failureText(s.unread.temporary)}` : ''}`,
    data: {
      screen: 'dashboard_edit', new: s.isNew, ...(s.isNew ? {} : { dashboard_id: s.id, base_version: s.version }), title: s.title, cluster: s.cluster,
      unsaved_changes: s.dirty, tab: s.tab, panels_total: s.panels.length, variables_total: s.variables,
      panels: s.panels.slice(0, TOLD), ...(s.panels.length > TOLD ? { panels_cut: true } : {}),
      ...(s.noSave ? { no_save: s.noSave } : {}),
      ...(s.saved ? { last_save: s.saved } : {}),
      ...(s.unread?.teams ? failureFields('teams', s.unread.teams) : {}),
      ...(s.unread?.teamsRefresh ? failureFields('teams_refresh', s.unread.teamsRefresh) : {}),
      ...(s.unread?.temporaryRefresh ? failureFields('temporary_limits_refresh', s.unread.temporaryRefresh) : {}),
      ...(s.unread?.temporary ? failureFields('temporary_limits', s.unread.temporary) : {}),
    },
  }
}

export interface PanelEditShown {
  isNew: boolean
  // the panel's kind now, and the kinds the answer already read suggests (best first)
  kind: string
  suggested: string[]
  // each query: its letter, its store and, for Prometheus, the builder's state (builderLayer), which holds the person's
  // choices and the query's own text and never a series or a value read from the store
  // cost: what the query's read is expected to bring (points a series holds, samples when known, heavy past the limits), numbers only
  queries: { ref_id: string; store: string; hidden?: boolean; builder?: unknown; cost?: { points: number; samples?: number; from_store?: true; heavy: boolean } }[]
  // the shape of the answer, as numbers (suggest.shapeLayer), none before an answer
  shape?: Record<string, unknown>
  // what the blank unit and title stand for, by name
  auto?: { unit?: string; title?: string }
  // the preview shows a query that is not the one on screen
  stale: boolean
  // what the preview tells of itself (PanelFrame's state, with its reason, as the panel says it): the error the person reads
  preview?: { state: string; reason?: string }
  // the draft's unit and threshold steps by their colours and values (the person's own settings, no reading of a store)
  draft?: { unit: string; thresholds: string[]; time_override?: string }
  // the fields the AI changed in this draft and has not been undone (query:A, kind, unit, thresholds, size, time)
  aiChanged?: string[]
}

/** The panel editor open over the draft: the panel's kind, its queries as the builder holds them, and the kinds suggested for its answer. */
export function panelEditLayer(s: PanelEditShown): AIContextInput {
  const stores = [...new Set(s.queries.map((q) => q.store))].join(', ') || 'none'
  return {
    // a window over the edit page, which holds the one 'base' layer: the chat is given both, this one as the window on top
    source: 'PanelEditor',
    summary: `Panel editor (${s.isNew ? 'new panel' : 'existing panel'}): ${s.kind}, ${s.queries.length} queries on ${stores}${s.stale ? ' · the preview is older than the queries' : ''}${s.suggested.length ? ` · suggested kinds: ${s.suggested.join(', ')}` : ''}`,
    data: {
      screen: 'dashboard_panel_edit', new: s.isNew, kind: s.kind, queries: s.queries.slice(0, TOLD), suggested_kinds: s.suggested,
      ...(s.shape ? { result_shape: s.shape } : {}), ...(s.auto ? { auto: s.auto } : {}), preview_stale: s.stale,
      ...(s.preview ? { preview: { state: s.preview.state, ...(s.preview.reason ? { reason: s.preview.reason.slice(0, 300) } : {}) } } : {}),
      ...(s.draft ? { draft: s.draft } : {}),
      ...(s.aiChanged && s.aiChanged.length > 0 ? { ai_changed: s.aiChanged } : {}),
    },
  }
}

export interface HistoryShown {
  id: string
  title: string
  current: number
  rows: VersionRow[]
  viewing: number | null
  // the last restore's answer, when there was one
  restored?: { kind: string; reason?: string; from?: number }
}

export function historyLayer(s: HistoryShown): AIContextInput {
  const restore = s.restored ? ` · last restore: ${s.restored.kind}${s.restored.reason ? ` (${s.restored.reason})` : ''}` : ''
  return {
    source: 'base',
    summary: `History of dashboard ${s.title}: ${s.rows.length} versions, current ${s.current}${s.viewing !== null ? `, version ${s.viewing} open` : ''}${restore}`,
    data: {
      screen: 'dashboard_history', dashboard_id: s.id, title: s.title, current_version: s.current, versions_total: s.rows.length,
      ...(s.viewing !== null ? { viewing_version: s.viewing } : {}),
      versions: s.rows.slice(0, TOLD).map((v) => ({ version: v.version, saved_at: v.created_at, by: v.author_user_id || undefined, note: v.message || undefined })),
      ...(s.rows.length > TOLD ? { versions_cut: true } : {}),
      ...(s.restored ? { last_restore: s.restored } : {}),
    },
  }
}

export interface ImportShown {
  fileName: string
  bytes: number
  cluster: string
  visibility: string
  // the pasted text could not be sent: it is empty, not JSON, not an object or too large
  local?: string
  // the Check answer
  check?: { kind: string; valid?: boolean; problems?: number; reason?: string; report?: ImportReport | null }
  // the Import answer
  result?: { kind: string; title?: string; reason?: string; problems?: number; report?: ImportReport | null }
  // the boxes of the values the file asks for: how many, and how many hold no value (never the values: they may be addresses or names)
  inputs?: { asked: number; empty: number }
}

/** The numbers of a conversion report as the screen's report lists them. */
export function reportCounts(r: ImportReport | null | undefined): Record<string, number> | undefined {
  return r ? { panels: r.panels, preserved: r.preserved.length, dropped: r.dropped.length, adjusted: r.adjusted.length, unsupported: r.unsupported.length } : undefined
}

export function importLayer(s: ImportShown): AIContextInput {
  const said = s.result
    ? s.result.kind === 'imported' ? `imported as ${s.result.title ?? ''}` : `import ${s.result.kind}${s.result.reason ? `: ${s.result.reason}` : ''}`
    : s.check ? `check ${s.check.kind === 'preview' ? (s.check.valid ? 'would store it' : 'would refuse it') : s.check.kind}` : s.local ? `not sendable: ${s.local}` : s.bytes > 0 ? 'text ready, not checked' : 'nothing pasted yet'
  const report = reportCounts(s.result?.report ?? s.check?.report)
  return {
    source: 'base',
    summary: `Import a Grafana dashboard to ${s.cluster === '*' ? 'any cluster' : s.cluster || 'no cluster'} · ${said}`,
    data: {
      screen: 'dashboard_import', ...(s.fileName ? { file: s.fileName } : {}), text_bytes: s.bytes, cluster: s.cluster, visibility: s.visibility,
      ...(s.local ? { not_sendable: s.local } : {}),
      ...(s.check ? { check: { kind: s.check.kind, ...(s.check.valid !== undefined ? { valid: s.check.valid } : {}), ...(s.check.problems ? { problems: s.check.problems } : {}), ...(s.check.reason ? { reason: s.check.reason } : {}) } } : {}),
      ...(s.result ? { result: { kind: s.result.kind, ...(s.result.reason ? { reason: s.result.reason } : {}), ...(s.result.problems ? { problems: s.result.problems } : {}) } } : {}),
      ...(report ? { report } : {}),
      ...(s.inputs && s.inputs.asked > 0 ? { inputs: { asked: s.inputs.asked, empty: s.inputs.empty } } : {}),
    },
  }
}
