// The Applications screen's two reads (k8s-service internal/k8s/applications*.go).

import { client } from './client'
import type { ResourceGraphGroupName } from './types'

// A first read of a large cluster takes longer than the client's 10 s; 60 s is what the gateway waits.
const APPLICATIONS_TIMEOUT_MS = 60_000

export type AppStatus = 'error' | 'warning' | 'healthy' | 'unknown' | 'none'
export type AppStoppedWhy = 'scaled_to_zero' | 'suspended' | 'no_nodes'

export interface AppObjectRef {
  kind: string
  namespace: string
  name: string
  // the reason's words (of `reason`)
  status?: string
  // beside a workload's own word, the word of a failing Pod it owns
  pod_status?: string
  why?: AppStoppedWhy
}

// no namespaces: the kind was read nowhere
export interface AppKindNotRead {
  kind: string
  namespaces?: string[]
}

export interface AppHead {
  key: string
  name: string
  namespace: string
  source: ResourceGraphGroupName['source']
  installation?: string
  namespaces: string[]
  status: AppStatus
  reason?: AppObjectRef
  stopped: AppObjectRef[]
  stopped_total?: number
}

export interface AppRow extends AppHead {
  workloads: Record<string, number>
  pods: { ready: number; total: number; error: number; past_failed: number }
  services: number
  ingresses: number
  pvcs: number
}

export interface ApplicationList {
  applications: AppRow[]
  none: Record<string, number>
  not_read: Record<string, number>
  kinds_not_read: AppKindNotRead[]
  limited_to_namespaces: boolean
  objects_read: number
  read_at: string
}

export interface AppObject {
  group?: string
  kind: string
  namespace?: string
  name: string
  state?: AppStatus
  status?: string
  stopped?: AppStoppedWhy
  created?: string
  // of a CronJob: its schedule's two times, and the newest failed Job still kept
  last_scheduled?: string
  last_success?: string
  failed_job?: string
  failed_at?: string // when failed_job failed; absent: not known
  stuck_job?: string // the running Job the CronJob's status is of
}

// The head fields are absent where no object of the key was read.
export interface ApplicationObjects extends Partial<Omit<AppHead, 'key' | 'namespaces'>> {
  key: string
  namespaces: string[]
  objects: AppObject[]
  counts: Record<string, number>
  total: number
  pods_total: number
  searched_namespaces: string[]
  limited_to_namespaces: boolean
  cluster_scoped_read: boolean
  kinds_not_read: AppKindNotRead[]
  not_told: number
  read_at: string
}

export interface AppMember {
  key: string
  name: string
  namespace?: string
  source: string
  installation?: string
  count: number
}

/** Which application each object of one list is in (the application filter). */
export interface AppMembers {
  apps: AppMember[]
  // namespace ('' for a kind without one) → name → [place in apps, or -1 no application, -2 not read; made, in seconds].
  // Not given for pods, which the server filters itself.
  rows?: Record<string, Record<string, [number, number]>>
  none: number
  not_read: number
  read_at: string
}

/** 202: the server is still reading the workloads; ask again, without refresh. */
export type AppReading = { reading: true }

export interface AppMembersParams {
  resource: string
  namespace?: string
  /** two or more, of a list the server filters */
  namespaces?: string
  /** `<namespace>/<name>` or `<name>`: these objects only */
  names?: string[]
  refresh?: boolean
  signal?: AbortSignal
}

const query = (namespaces: string[], refresh: boolean): Record<string, string> => ({
  ...(namespaces.length ? { namespaces: namespaces.join(',') } : {}),
  ...(refresh ? { refresh: '1' } : {}),
})

export const applicationsApi = {
  getApplications: async (namespaces: string[], refresh = false): Promise<ApplicationList> => {
    const { data } = await client.get('/cluster/applications', { params: query(namespaces, refresh), timeout: APPLICATIONS_TIMEOUT_MS })
    return data
  },

  // the filter says its own refusal and failure, under the list's filters: not the list's
  getAppMembers: async ({ resource, namespace, namespaces, names, refresh, signal }: AppMembersParams): Promise<AppMembers | AppReading> => {
    const params = { resource, ...(namespace ? { namespace } : {}), ...(namespaces ? { namespaces } : {}), ...(names ? { names: names.join(',') } : {}), ...(refresh ? { refresh: '1' } : {}) }
    const { data } = await client.get('/cluster/applications/members', { params, signal, timeout: APPLICATIONS_TIMEOUT_MS, ownsRefusal: true, listStatus: false })
    return data
  },

  getApplicationObjects: async (app: string, namespaces: string[], refresh = false): Promise<ApplicationObjects> => {
    const { data } = await client.get('/cluster/applications/objects', { params: { app, ...query(namespaces, refresh) }, timeout: APPLICATIONS_TIMEOUT_MS })
    return data
  },
}
