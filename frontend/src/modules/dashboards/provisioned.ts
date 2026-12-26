// Dashboards kept from files (modules.dashboards.provisioning): a person changes none of them. The answers carry
// `provisioned`; here are the words for the files' owner, the copy a person makes instead, the status of the scans,
// and a dashboard written as a ConfigMap to be kept from files.

import type { TFunction } from 'i18next'

import { client } from '@/services/api/client'
import { asLinks } from './libraryPanels'
import { libraryVariablesApi, unlinkedVariable } from './libraryVariables'
import type { Dashboard } from './model'
import { saveDashboard, type SaveOutcome } from './writes'
import type { dashboardsApi } from './api'

const OWNER = 'provisioner:'

/** "Files of <source>" for the author or owner a scan writes as, null for a person's id. */
export function filesOwner(t: TFunction, id: string | undefined): string | null {
  return id?.startsWith(OWNER) ? t('dashboards.provisioning.filesOf', { source: id.slice(OWNER.length) }) : null
}

/** The document a copy of a kept dashboard is made from: a new one of the person's, not locked from the start. */
export function copyDocumentOf(d: Dashboard): Dashboard {
  const { id: _id, version: _version, ...metadata } = d.metadata
  const ext = { ...((d.spec.ext ?? {}) as Record<string, unknown>) }
  if (ext.editable === false) delete ext.editable
  const { ext: _ext, ...spec } = d.spec
  return { ...d, metadata, spec: { ...spec, ...(Object.keys(ext).length > 0 ? { ext } : {}) } } as Dashboard
}

/**
 * A link the person may not read (a library variable of every cluster, for a grant on one) cannot be saved by them: the
 * copy takes the definition the dashboard was read with as its own variable.
 */
async function ownWhereUnreadable(d: Dashboard, get: typeof libraryVariablesApi.get): Promise<Dashboard> {
  const variables = d.spec.variables
  if (!variables?.some((v) => v.libraryVariable)) return d
  const out = await Promise.all(variables.map(async (v) => {
    if (!v.libraryVariable || v.libraryVariable.missing) return v
    try {
      await get(v.libraryVariable.id)
      return v
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status
      return status === 403 || status === 404 ? unlinkedVariable(v) : v
    }
  }))
  return { ...d, spec: { ...d.spec, variables: out } }
}

/** A private copy. A name the folder already holds gets "-2" once; any other refusal is answered as it came. */
export async function saveAsCopy(api: Pick<typeof dashboardsApi, 'validate' | 'create' | 'update'>, d: Dashboard, get = libraryVariablesApi.get): Promise<SaveOutcome> {
  const doc = copyDocumentOf(await ownWhereUnreadable(d, get))
  const first = await saveDashboard(api, { dashboard: doc, visibility: 'private' })
  if (first.kind !== 'nameTaken') return first
  const name = `${doc.metadata.name.slice(0, 61).replace(/-+$/, '')}-2`
  return saveDashboard(api, { dashboard: { ...doc, metadata: { ...doc.metadata, name } }, visibility: 'private' })
}

// characters YAML does not take as they are inside a block: written as JSON writes them escaped, so the document is the same
const NOT_IN_YAML = /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g

/** A ConfigMap holding the dashboard's file, as kubeast-dashboards pull writes it (two-space JSON, a newline at the end). */
export function configMapOf(d: Dashboard): { file: string; yaml: string } {
  const name = d.metadata.name
  // the Grafana JSON an import came from stays out: it is not drawn, and may hold what was never meant for a file
  const { raw: _raw, ...source } = (d.source ?? {}) as NonNullable<Dashboard['source']> & { raw?: unknown }
  const json = JSON.stringify(asLinks(d.source ? { ...d, source } : d), null, 2).replace(NOT_IN_YAML, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  const yaml = [
    'apiVersion: v1',
    'kind: ConfigMap',
    'metadata:',
    `  name: ${name}-dashboard`,
    'data:',
    `  ${name}.dashboard.json: |`,
    ...json.split('\n').map((line) => `    ${line}`),
    '',
  ].join('\n')
  return { file: `${name}.configmap.yaml`, yaml }
}

export interface ProvisioningSource {
  name: string
  visibility: string
  last_scan_at?: string
  trigger?: string
  files: number
  unchanged: number
  created: number
  updated: number
  restored: number
  missing: number
  ignored: number
  failed: number
  failures: Array<{ file: string; reason: string }> | null
  complete: boolean
}

export interface ProvisioningStatus {
  pod: string
  watch: string
  reconcile_minutes: number
  sources: ProvisioningSource[] | null
}

export const provisioningApi = {
  status: async (signal?: AbortSignal): Promise<ProvisioningStatus> => (await client.get('/dashboards/provisioning/status', { signal })).data,
  // POST: a dashboard.dashboard.provision row; 202 while the scan is still going
  reload: async (): Promise<{ answer: ProvisioningStatus; done: boolean }> => {
    const res = await client.post('/dashboards/provisioning/reload')
    return { answer: res.data, done: res.status !== 202 }
  },
}
