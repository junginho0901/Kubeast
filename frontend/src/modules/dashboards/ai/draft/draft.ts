import { hasPermission, type PermissionMatrix } from '@/utils/permissions'
import type { AIState } from '@/utils/features'
import { PROBLEM_CHECKS, type DashboardPlan } from '@/components/dashboardPlan'
import { canEditOr, makesOn, type EditFacts, type Grants } from '../../access'
import type { Dashboard } from '../../model'
import { MAX_MESSAGE } from '../../writes'

// The new-dashboard screen's "AI로 만들기": the pure parts. Nothing here sends or saves; the draft's card is the AI Chat
// builder's, and the person's save in the editor is the approval.

export const DRAFT_PERMISSION = 'ai.tool.dashboards_create'
export const DRAFT_TOOL = 'dashboards_create'
export const EXAMPLES = ['a', 'b', 'c', 'd', 'e', 'f'] as const
export type ExampleKey = (typeof EXAMPLES)[number]
// the metric names an example needs in the cluster; one with none is always shown (6 fill two rows of three)
export const EXAMPLE_NEEDS: Record<ExampleKey, readonly string[]> = {
  a: ['kube_node_status_condition'],
  b: ['kube_pod_container_status_restarts_total'],
  c: ['kubelet_volume_stats_used_bytes'],
  d: ['kube_deployment_status_replicas_available'],
  e: [],
  f: [],
}
export const MAX_DRAFT_CHARS = 2000
// the most characters of the document a change is asked of (the server's limit)
export const MAX_BASE_CHARS = 60_000

export interface DraftOffer {
  ai: AIState
  modulesOn: readonly string[]
  matrix: PermissionMatrix
  me: Grants | undefined
  cluster: string
  panels: number
}

/** The box is drawn only when the AI, the dashboards module, the tool's permission and a change of dashboards are all there and the dashboard has no panel. */
export function draftOffered({ ai, modulesOn, matrix, me, cluster, panels }: DraftOffer): boolean {
  return ai === 'on'
    && modulesOn.includes('dashboards')
    && hasPermission(matrix, DRAFT_PERMISSION, cluster)
    && makesOn(me, cluster)
    && panels === 0
}

/** "Change with the AI" on a dashboard that has panels: as the box, and only on a dashboard of the console's cluster or of every cluster, where the queries are checked. */
export function fixOffered({ dashboardCluster, dashboard, panels, ...offer }: DraftOffer & { dashboardCluster: string; dashboard?: EditFacts }): boolean {
  return panels > 0 && (dashboardCluster === '*' || dashboardCluster === offer.cluster) && draftOffered({ ...offer, panels: 0 }) && canEditOr(dashboard, true)
}

export const hasPanels = (doc: Dashboard | undefined): boolean => Object.keys(doc?.spec.panels ?? {}).length > 0

export interface DraftCall {
  function?: string
  approval_id?: string
  approval_status?: string
  [key: string]: unknown
}

/** The card the draft stands on: the last create of a dashboard whose approval still waits (a replaced or rejected one is skipped). */
export function pickCard(toolCalls: readonly DraftCall[] | undefined): { id: string; call: DraftCall } | null {
  const calls = toolCalls ?? []
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i]
    if (c?.function === DRAFT_TOOL && c.approval_id && c.approval_status === 'pending') return { id: String(c.approval_id), call: c }
  }
  return null
}

// The tools' names as the progress line says them (a key of dashboards.ai.draft.step.*).
const STEPS: Record<string, string> = {
  metrics_names: 'metrics', metrics_labels: 'metrics', logs_labels: 'metrics', traces_tags: 'metrics',
  dashboards_search: 'search', dashboards_create: 'check',
}

/** The step the last call of the turn is in, as a key of dashboards.ai.draft.step. */
export function stepOf(toolCalls: readonly DraftCall[] | undefined): string {
  const last = (toolCalls ?? [])[(toolCalls ?? []).length - 1]
  const name = last?.function
  if (typeof name !== 'string') return 'start'
  return STEPS[name] ?? 'cluster'
}

const empty = (v: unknown) => typeof v !== 'string' || v.trim() === ''

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * The editor's document with the draft's spec whole (panels, layout, variables, time). The draft's title, name and tags
 * come only where the editor has none; what the person chose (scope, folder) stays. `origin` is the document
 * a change was asked of: a title, tags or description the change made differ from it, and those are taken.
 */
export function mergeDraft(editor: Dashboard, draft: Dashboard, origin?: Dashboard): Dashboard {
  const metadata = { ...editor.metadata }
  if (empty(metadata.title)) metadata.title = draft.metadata.title ?? ''
  if (empty(metadata.name)) metadata.name = draft.metadata.name ?? ''
  if (!metadata.tags?.length && draft.metadata.tags?.length) metadata.tags = draft.metadata.tags
  if (origin) {
    if (!empty(draft.metadata.title) && draft.metadata.title !== origin.metadata.title) metadata.title = draft.metadata.title
    if (!same(draft.metadata.tags ?? [], origin.metadata.tags ?? [])) {
      if (draft.metadata.tags?.length) metadata.tags = draft.metadata.tags
      else delete metadata.tags
    }
    if ((draft.metadata.description ?? '') !== (origin.metadata.description ?? '')) {
      if (draft.metadata.description) metadata.description = draft.metadata.description
      else delete metadata.description
    }
  }
  return { ...editor, metadata, spec: draft.spec }
}

/** Whether putting the draft in would write over something the person changed since `since`, the editor's document when the change was asked. */
export function overwrites(editor: Dashboard, since: Dashboard, draft: Dashboard, origin?: Dashboard): boolean {
  if (!same(editor.spec, since.spec)) return true
  const merged = mergeDraft(editor, draft, origin)
  const lost = (of: (d: Dashboard) => unknown) => !same(of(editor), of(since)) && !same(of(merged), of(editor))
  return lost((d) => d.metadata.title ?? '') || lost((d) => d.metadata.tags ?? []) || lost((d) => d.metadata.description ?? '')
}

/** The save message's default: which card the document came from (the version history keeps it next to the audit rows). */
export function saveMessage(approvalId: string, words: (id: string) => string): string {
  return words(approvalId.slice(0, 8)).slice(0, MAX_MESSAGE)
}

/** The titles (the id where a panel has none) of the plan's panels the check found a problem in: the panel's own, or any one query's. */
export function failingPanels(plan: DashboardPlan | null): string[] {
  const out: string[] = []
  for (const p of plan?.panels ?? []) {
    if (p.problem || (p.queries ?? []).some((q) => PROBLEM_CHECKS.has(q.check))) out.push(p.title || p.id)
  }
  return out
}

export const SESSION_GONE = 'dashboards.ai.draft.refused.sessionGone'

/**
 * The key of dashboards.ai.draft.refused.* that says a refusal in words, by its status and the server's detail (a 404 is the
 * module off or the session gone, a 503 the audit store or anything that stopped the server); null for a refusal with none
 * (the server's text is shown then).
 */
export function refusalKey(status?: number, detail = ''): string | null {
  const d = detail.toLowerCase()
  switch (status) {
    case 403: case 409: case 429: return `dashboards.ai.draft.refused.${status}`
    case 404:
      if (d.includes('session not found')) return SESSION_GONE
      return d.includes('module is off') ? 'dashboards.ai.draft.refused.404' : null
    case 503: return d.includes('audit unavailable') ? 'dashboards.ai.draft.refused.503' : 'dashboards.ai.draft.refused.wait'
    default: return null
  }
}

/** The panel titles joined for a message, the last ones left out ("+k") until the message built from them is within the limit. */
export function fitPanels(titles: readonly string[], build: (joined: string) => string, limit = 1500): string {
  let n = titles.length
  const joined = () => titles.slice(0, n).join(', ') + (n < titles.length ? ` +${titles.length - n}` : '')
  while (n > 1 && build(joined()).length > limit) n--
  return build(joined()).slice(0, limit)
}
