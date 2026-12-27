// Helm API + Helm-specific types. Unlike the other domain files,
// helm is exposed as a nested namespace (`api.helm.<call>`) for
// historical reasons — call sites all use that form so the shape is
// preserved.

import { client } from './client'

// ===== Helm types =====
// Lived in api.ts originally; consumers import them from
// '@/services/api' directly, so index.ts re-exports these.

export type HelmSection = 'manifest' | 'values' | 'notes' | 'hooks'

export interface HelmReleaseSummary {
  name: string
  namespace: string
  revision: number
  status: string
  chart: string
  chartVersion: string
  appVersion: string
  updated: string
}

export interface HelmReleaseDetail extends HelmReleaseSummary {
  description: string
  values?: Record<string, unknown>
  notes?: string
  manifest?: string
  // the revision's subcharts: the values of such a release cannot be changed here
  subcharts?: string[]
}

export interface HelmHistoryEntry {
  revision: number
  status: string
  chartVersion: string
  appVersion: string
  updated: string
  description: string
}

export interface HelmReleaseResource {
  kind: string
  apiVersion: string
  name: string
  namespace?: string
}

export interface HelmSectionResponse {
  section: HelmSection
  content: string
}

export interface HelmRevisionSectionResponse {
  revision: number
  section: HelmSection
  content: string
}

export interface HelmDiffResponse {
  from: number
  to: number
  section: HelmSection
  diff: string
}

export interface HelmRollbackResponse {
  dryRun: boolean
  fromRevision: number
  toRevision: number
  newRevision?: number
  status?: string
  diff?: string
}

export interface HelmRemovedResource {
  kind: string
  namespace?: string
  name: string
}

export interface HelmUpgradeResponse {
  dryRun: boolean
  fromRevision: number
  // that revision's status, on a preview
  fromStatus?: string
  newRevision?: number
  status?: string
  diff?: string
  chartVersion: string
  // resources the save would delete although the stored chart and values do not render them
  removes?: HelmRemovedResource[]
  // where a value hidden from the caller stays as it was, for a caller without resource.secret.reveal
  kept_masked?: string[]
  // where such a value was written over or removed, which a masked diff cannot show; names only, no value
  changed_masked?: string[]
  // the values sent differ from those the caller read, which the diff may not show
  values_changed?: boolean
  // the screen's own: why the dry run gave no answer, in place of a diff (pages/helm/modals/upgradePreview)
  failed?: string
}

export interface HelmUninstallResponse {
  dryRun: boolean
  release: string
  namespace: string
  keepHistory: boolean
  resources?: HelmReleaseResource[]
  info?: string
}

export interface HelmTestHookResult {
  name: string
  phase: string
  logs?: string
  failed: boolean
}

export interface HelmTestResponse {
  success: boolean
  hooks: HelmTestHookResult[] | null
  // Helm's message when a hook failed
  error?: string
}

// ===== Helm API =====

// A write waits for the chart's hooks, far past the client's 10 s, and under the gateway's 60 s: past this the screen
// says the action may still be running (pages/helm/modals/writeFailure).
const HELM_WRITE_TIMEOUT_MS = 55_000

export const helmApi = {
  // force_refresh: read the cluster again instead of the server's 30-second list cache (the page's Refresh).
  listReleases: async (params?: { namespace?: string; status?: string; force_refresh?: boolean }): Promise<HelmReleaseSummary[]> => {
    const { data } = await client.get('/helm/releases', { params })
    return Array.isArray(data?.items) ? data.items : []
  },

  getRelease: async (namespace: string, name: string): Promise<HelmReleaseDetail> => {
    const { data } = await client.get(`/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`)
    return data as HelmReleaseDetail
  },

  getSection: async (
    namespace: string,
    name: string,
    section: HelmSection,
  ): Promise<HelmSectionResponse> => {
    const { data } = await client.get(
      `/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/${section}`,
    )
    return data as HelmSectionResponse
  },

  getHistory: async (namespace: string, name: string): Promise<HelmHistoryEntry[]> => {
    const { data } = await client.get(
      `/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/history`,
    )
    return Array.isArray(data?.items) ? data.items : []
  },

  getRevisionSection: async (
    namespace: string,
    name: string,
    revision: number,
    section: HelmSection,
  ): Promise<HelmRevisionSectionResponse> => {
    const { data } = await client.get(
      `/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/revisions/${revision}/${section}`,
    )
    return data as HelmRevisionSectionResponse
  },

  getResources: async (namespace: string, name: string): Promise<HelmReleaseResource[]> => {
    const { data } = await client.get(
      `/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/resources`,
    )
    return Array.isArray(data?.items) ? data.items : []
  },

  getImages: async (namespace: string, name: string): Promise<string[]> => {
    const { data } = await client.get(
      `/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/images`,
    )
    return Array.isArray(data?.items) ? data.items : []
  },

  diff: async (
    namespace: string,
    name: string,
    payload: { from: number; to: number; section: HelmSection },
  ): Promise<HelmDiffResponse> => {
    const { data } = await client.post(
      `/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/diff`,
      payload,
    )
    return data as HelmDiffResponse
  },

  rollback: async (
    namespace: string,
    name: string,
    payload: { revision: number; dryRun: boolean },
  ): Promise<HelmRollbackResponse> => {
    const { data } = await client.post(
      `/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/rollback`,
      payload,
      { timeout: HELM_WRITE_TIMEOUT_MS },
    )
    return data as HelmRollbackResponse
  },

  upgradeValues: async (
    namespace: string,
    name: string,
    payload: { values: string; dryRun: boolean; fromRevision?: number; confirmRemoved?: HelmRemovedResource[] },
  ): Promise<HelmUpgradeResponse> => {
    const { data } = await client.put(
      `/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/values`,
      payload,
      { timeout: HELM_WRITE_TIMEOUT_MS },
    )
    return data as HelmUpgradeResponse
  },

  test: async (namespace: string, name: string): Promise<HelmTestResponse> => {
    const { data } = await client.post(
      `/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/test`,
      undefined,
      { timeout: HELM_WRITE_TIMEOUT_MS },
    )
    return data as HelmTestResponse
  },

  uninstall: async (
    namespace: string,
    name: string,
    opts: { keepHistory?: boolean; dryRun?: boolean },
  ): Promise<HelmUninstallResponse> => {
    const { data } = await client.delete(
      `/helm/releases/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`,
      {
        timeout: HELM_WRITE_TIMEOUT_MS,
        params: {
          ...(opts.keepHistory !== undefined ? { keepHistory: opts.keepHistory } : {}),
          ...(opts.dryRun !== undefined ? { dryRun: opts.dryRun } : {}),
          // The server refuses a real uninstall unless the release name is echoed back.
          ...(opts.dryRun ? {} : { confirm: name }),
        },
      },
    )
    return data as HelmUninstallResponse
  },
}
