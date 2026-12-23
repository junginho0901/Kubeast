// Approvals that ended while their cards may be on screen: a dashboards builder's newer card replaced them in the same
// chat (ai-service's approvals_superseded event). Each card on screen whose id is named reads its approval again.

export const APPROVALS_ENDED_EVENT = 'kubeast:approvals-ended'

export function announceApprovalsEnded(ids: string[]): void {
  if (ids.length === 0) return
  try {
    window.dispatchEvent(new CustomEvent(APPROVALS_ENDED_EVENT, { detail: ids }))
  } catch {
    // no window (a test without one): nothing is on screen
  }
}

/** The approval ids an APPROVALS_ENDED_EVENT names. */
export function endedApprovals(event: Event): string[] {
  const detail = (event as CustomEvent<unknown>).detail
  return Array.isArray(detail) ? detail.map(String) : []
}
