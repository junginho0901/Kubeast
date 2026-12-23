import type { ModulesOn } from '@/modules/useModulesOn'

// The preview of a dashboard the AI drafted, on its approval card (the dashboards module's /dashboards/preview/:approvalId):
// offered for a waiting card of the tool that makes a new dashboard, while the dashboards module is on and the person may
// read dashboards on the card's cluster. A change of a saved dashboard holds a patch, not a document, so it has none.
export const PREVIEW_TOOL = 'dashboards_create'
const PREVIEW_MODULE = 'dashboards'
const PREVIEW_PERMISSION = 'resource.dashboard.read'

export const previewPath = (approvalId: string): string => `/dashboards/preview/${encodeURIComponent(approvalId)}`

/** The card gets a Preview link: a waiting create, the module on (its list is an answer), and read on its cluster. */
export function previewShown(tool: string, status: string, modules: ModulesOn, has: (perm: string, cluster: string) => boolean, cluster: string): boolean {
  return tool === PREVIEW_TOOL && status === 'pending' && modules.known && modules.names.includes(PREVIEW_MODULE) && has(PREVIEW_PERMISSION, cluster)
}
