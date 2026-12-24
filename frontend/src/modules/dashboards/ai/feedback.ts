import { client } from '@/services/api/client'

// The marks on the AI help's answers: good or bad, and for a bad one a reason from the list below. Only these values
// are sent: no question, answer or query. The answer's own id (made here for each answer) makes a changed mind the same
// row on the server (dashboards-service POST /dashboards/ai-feedback).

export const FEEDBACK_SURFACES = ['view', 'editor', 'explore'] as const
export const FEEDBACK_TASKS = ['explain_panel', 'fix_query', 'write_query', 'adjust', 'write_transform', 'explain_transform'] as const
export const FEEDBACK_REASONS = ['wrong', 'unclear', 'not_useful', 'slow', 'other'] as const

export type FeedbackSurface = (typeof FEEDBACK_SURFACES)[number]
export type FeedbackTask = (typeof FEEDBACK_TASKS)[number]
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number]

/** Whether the server takes a mark for this task. */
export const isFeedbackTask = (task: string): task is FeedbackTask => (FEEDBACK_TASKS as readonly string[]).includes(task)

export interface FeedbackMark {
  cluster: string
  dashboardId: string
  surface: FeedbackSurface
  task: FeedbackTask
  answerId: string
  value: 'up' | 'down'
  reason: FeedbackReason | ''
  model?: string
}

/** The request body of a mark; a reason goes only with a bad mark, a model only when it is a name. */
export function feedbackBody(m: FeedbackMark) {
  return {
    cluster: m.cluster,
    ...(m.dashboardId ? { dashboard_id: m.dashboardId } : {}),
    surface: m.surface,
    task: m.task,
    answer_id: m.answerId,
    value: m.value,
    ...(m.value === 'down' && m.reason ? { reason: m.reason } : {}),
    ...(m.model && /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/.test(m.model) ? { model: m.model } : {}),
  }
}

export async function sendFeedback(m: FeedbackMark): Promise<void> {
  await client.post('/dashboards/ai-feedback', feedbackBody(m))
}

/** A new id for an answer (a UUID). */
export function newAnswerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${(8 + Math.floor(Math.random() * 4)).toString(16)}${hex(3)}-${hex(12)}`
}
