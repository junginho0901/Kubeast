// Lifting the lock of a dashboard: one JSON Patch operation on /spec/ext/editable, never a save of the whole document. The
// service takes a save or a patch from a locked dashboard only when it differs from the stored document by the lock alone
// (compared by meaning, not by bytes, so another order of an object's keys is the same document). It can still be refused (a 409 of
// the lock's own, a version conflict, a document the service finds changed by more than the lock): the reason is then said
// as the service gives it, never taken for done.

import type { dashboardsApi } from './api'
import type { Dashboard } from './model'
import { DASHBOARD_LOCKED, DASHBOARD_VIEW_ONLY, failureOf } from './writes'

export const unlockOperation = { op: 'add', path: '/spec/ext/editable', value: true } as const

export type UnlockOutcome = { ok: true } | { ok: false; reason: string; locked: boolean; viewOnly?: boolean }

/** Sends the one operation at the version the dashboard was read at. A 409 that is the lock's own is told from a version conflict by its code. */
export async function unlockDashboard(api: Pick<typeof dashboardsApi, 'patch'>, d: Pick<Dashboard, 'metadata'>): Promise<UnlockOutcome> {
  try {
    await api.patch(d.metadata.id ?? '', { version: d.metadata.version ?? 0, operations: [unlockOperation] })
    return { ok: true }
  } catch (err) {
    const f = failureOf(err)
    return { ok: false, reason: f.reason, locked: f.code === DASHBOARD_LOCKED, ...(f.code === DASHBOARD_VIEW_ONLY ? { viewOnly: true } : {}) }
  }
}
