export type EditBlock = 'name' | 'promAuth' | 'promService' | 'promUrl' | 'lsAuth' | 'lsUrl' | 'lsService' | 'trace' | 'labelNames'

export type EditChecks = {
  nameFilled: boolean
  authComplete: boolean
  serviceValid: boolean
  promUrlProblem: unknown
  lsAuthComplete: boolean
  lsUrlProblem: unknown
  lsServiceProblem: unknown
  traceValid: boolean
  // absent reads as valid
  labelNamesValid?: boolean
}

// The first field the edit window is refusing, in the order the fields are on the page: Save is off for it, and the footer says which.
export function editBlock(c: EditChecks): EditBlock | null {
  if (!c.nameFilled) return 'name'
  if (!c.serviceValid) return 'promService'
  if (c.promUrlProblem) return 'promUrl'
  if (!c.authComplete) return 'promAuth'
  if (c.lsUrlProblem) return 'lsUrl'
  if (c.lsServiceProblem) return 'lsService'
  if (!c.lsAuthComplete) return 'lsAuth'
  if (!c.traceValid) return 'trace'
  if (c.labelNamesValid === false) return 'labelNames'
  return null
}

export const EDIT_BLOCK_TEXT: Record<EditBlock, { key: string; defaultValue: string }> = {
  name: { key: 'cluster.edit.blocked.name', defaultValue: 'Not saved yet: the display name is empty.' },
  promAuth: { key: 'cluster.edit.blocked.promAuth', defaultValue: 'Not saved yet: the Prometheus authentication has no credentials.' },
  promService: { key: 'cluster.edit.blocked.promService', defaultValue: 'Not saved yet: the Prometheus Service is not in namespace/service:port form.' },
  promUrl: { key: 'cluster.edit.blocked.promUrl', defaultValue: 'Not saved yet: the Prometheus URL is not valid.' },
  lsAuth: { key: 'cluster.edit.blocked.lsAuth', defaultValue: 'Not saved yet: the log search authentication has no credentials.' },
  lsUrl: { key: 'cluster.edit.blocked.lsUrl', defaultValue: 'Not saved yet: the log search URL is not valid.' },
  lsService: { key: 'cluster.edit.blocked.lsService', defaultValue: 'Not saved yet: the log search Service is wrong (see its hint).' },
  trace: { key: 'cluster.edit.blocked.trace', defaultValue: 'Not saved yet: the Trace store needs a fix (see its hint).' },
  labelNames: { key: 'cluster.edit.blocked.labelNames', defaultValue: 'Not saved yet: a name under Label names is not valid (see its hint).' },
}
