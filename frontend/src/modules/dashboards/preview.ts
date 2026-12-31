// The preview of an AI draft (docs/dashboards.md, "Temporary dashboards"): the dashboard document a waiting approval card
// of dashboards_create holds, drawn before the person approves it. The approval is the person's own (ai-service answers
// another's as not found) and nothing is saved: the page is the view of the document with nothing to change.

import type { ToolApproval } from '@/services/api/ai'
import { PREVIEW_TOOL } from '@/utils/draftPreview'
import type { Dashboard, DashboardEnvelope } from './model'

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The card can be previewed while it waits: a dashboard to be created that nobody has decided on yet. */
export function previewable(tool: string, status: ToolApproval['status']): boolean {
  return tool === PREVIEW_TOOL && status === 'pending'
}

/**
 * The dashboard the waiting card would save, as the view draws it (no id, version 0, its cluster the chat's where the
 * document names none), or null when the card is not a waiting create of a dashboard or its document has no panels
 * and layout to draw.
 */
export function draftEnvelope(approval: Pick<ToolApproval, 'tool' | 'status' | 'args' | 'cluster' | 'created_at'>): DashboardEnvelope | null {
  if (!previewable(approval.tool, approval.status) || !isObject(approval.args)) return null
  const doc = approval.args.dashboard
  if (!isObject(doc) || !isObject(doc.metadata) || !isObject(doc.spec) || !isObject(doc.spec.panels) || !isObject(doc.spec.layout)) return null
  if (!isObject(doc.spec.time)) return null
  const metadata = doc.metadata as unknown as Dashboard['metadata']
  const scope = isObject(metadata.scope) ? metadata.scope : { cluster: '' }
  const dashboard = {
    ...(doc as unknown as Dashboard),
    metadata: { ...metadata, id: '', version: 0, scope: { ...scope, cluster: scope.cluster || approval.cluster } },
  } as Dashboard
  const at = approval.created_at ?? new Date(0).toISOString()
  return { dashboard, visibility: approval.args.visibility === 'shared' ? 'shared' : 'private', ...(approval.args.edit_access === 'owner' ? { edit_access: 'owner' as const } : {}), owner_user_id: '', created_at: at, updated_at: at }
}
