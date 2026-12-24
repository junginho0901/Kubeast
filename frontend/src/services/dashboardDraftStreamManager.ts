import { onSessionChange } from './auth'
import { ChatStreamManager } from './chatStreamManager'
import { clusterHeaders } from './clusterRef'

/**
 * The new-dashboard screen's AI draft: its own stream manager, apart from AI Chat's and the floating chat's.
 *
 * `POST /api/v1/ai/sessions/{id}/dashboard-draft` (JSON body `{ message }`, the console's cluster in X-Cluster-Name).
 */
export const dashboardDraftStreamManager = new ChatStreamManager({
  endpoint: '/api/v1/ai/sessions/{sessionId}/dashboard-draft',
  bodyJson: true,
  extraHeaders: clusterHeaders,
})
onSessionChange(dashboardDraftStreamManager.reset)
