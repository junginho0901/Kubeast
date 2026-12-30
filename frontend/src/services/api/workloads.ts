// Workloads API — deployments / replicasets / statefulsets / daemonsets
// / jobs / cronjobs / hpa / vpa / pdb. Pod / podlogs / podrbac live in
// pods.ts.

import { client, OF_WINDOW } from './client'
import { toCluster } from './toCluster'
import type {
  CronJobInfo,
  DaemonSetInfo,
  DeploymentInfo,
  HPAInfo,
  JobInfo,
  PDBInfo,
  ReplicaSetInfo,
  RevisionDiff,
  ServiceContext,
  StatefulSetInfo,
  VPAInfo,
  WorkloadPage,
  WorkloadPageParams,
} from './types'

const workloadPlural = (kind: string) => (kind === 'Deployment' ? 'deployments' : kind === 'DaemonSet' ? 'daemonsets' : 'statefulsets')

export const workloadsApi = {
  /** The first rows of one cluster's Deployments, StatefulSets or DaemonSets; its refusal and failure are the caller's to say. */
  getWorkloadPage: async (kind: 'deployments' | 'statefulsets' | 'daemonsets', params: WorkloadPageParams, limits?: { signal?: AbortSignal; timeout?: number }): Promise<WorkloadPage> => {
    const { data } = await client.get(`/cluster/${kind}/page`, { params, ...limits, ownsRefusal: true as const, listStatus: false as const })
    return data
  },

  getServiceContext: async (resourceType: string, namespace: string, name: string, cluster?: string, signal?: AbortSignal): Promise<ServiceContext> => {
    const { data } = await client.get('/cluster/service-context', {
      params: { resource_type: resourceType, namespace, resource_name: name, ...(cluster ? { cluster } : {}) },
      signal,
      ...OF_WINDOW,
    })
    return data
  },

  // Deployments
  getDeployments: async (namespace: string, forceRefresh = false): Promise<DeploymentInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/deployments`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllDeployments: async (forceRefresh = false): Promise<DeploymentInfo[]> => {
    const { data } = await client.get('/cluster/deployments/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeDeployment: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/deployments/${name}/describe`)
    return data
  },

  deleteDeployment: async (namespace: string, deploymentName: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/deployments/${deploymentName}`, toCluster(cluster))
  },

  // StatefulSets
  getStatefulSets: async (namespace: string, forceRefresh = false): Promise<StatefulSetInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/statefulsets`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllStatefulSets: async (forceRefresh = false): Promise<StatefulSetInfo[]> => {
    const { data } = await client.get('/cluster/statefulsets/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeStatefulSet: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/statefulsets/${name}/describe`)
    return data
  },

  deleteStatefulSet: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/statefulsets/${name}`, toCluster(cluster))
  },

  // DaemonSets
  getDaemonSets: async (namespace: string, forceRefresh = false): Promise<DaemonSetInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/daemonsets`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllDaemonSets: async (forceRefresh = false): Promise<DaemonSetInfo[]> => {
    const { data } = await client.get('/cluster/daemonsets/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeDaemonSet: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/daemonsets/${name}/describe`)
    return data
  },

  deleteDaemonSet: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/daemonsets/${name}`, toCluster(cluster))
  },

  // Jobs
  getJobs: async (namespace: string, forceRefresh = false): Promise<JobInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/jobs`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllJobs: async (forceRefresh = false): Promise<JobInfo[]> => {
    const { data } = await client.get('/cluster/jobs/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeJob: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/jobs/${name}/describe`)
    return data
  },

  // `created` (the Job's creation time, unix seconds): the server refuses with 409 when the Job of that name was made again since;
  // `cluster` names the cluster the call goes to (a bulk window names the one it opened on)
  deleteJob: async (namespace: string, name: string, created?: number, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/jobs/${name}`, {
      params: { ...(created ? { created } : {}), ...(cluster ? { cluster } : {}) },
    })
  },

  // CronJobs
  getCronJobs: async (namespace: string, forceRefresh = false): Promise<CronJobInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/cronjobs`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllCronJobs: async (forceRefresh = false): Promise<CronJobInfo[]> => {
    const { data } = await client.get('/cluster/cronjobs/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeCronJob: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/cronjobs/${name}/describe`)
    return data
  },

  deleteCronJob: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/cronjobs/${name}`, toCluster(cluster))
  },

  suspendCronJob: async (namespace: string, name: string, suspend: boolean, cluster?: string): Promise<void> => {
    await client.patch(`/cluster/namespaces/${namespace}/cronjobs/${name}/suspend`, { suspend }, toCluster(cluster))
  },

  triggerCronJob: async (namespace: string, name: string, cluster?: string): Promise<{ job_name: string }> => {
    const { data } = await client.post(`/cluster/namespaces/${namespace}/cronjobs/${name}/trigger`, undefined, toCluster(cluster))
    return data
  },

  getCronJobOwnedJobs: async (namespace: string, name: string): Promise<any[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/cronjobs/${name}/jobs`, OF_WINDOW)
    return data
  },

  // ReplicaSets
  getReplicaSets: async (namespace: string, forceRefresh = false): Promise<ReplicaSetInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/replicasets`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllReplicaSets: async (forceRefresh = false): Promise<ReplicaSetInfo[]> => {
    const { data } = await client.get('/cluster/replicasets/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeReplicaSet: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/replicasets/${name}/describe`)
    return data
  },

  deleteReplicaSet: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/replicasets/${name}`, toCluster(cluster))
  },

  // Workload revisions / rollback (Deployment / DaemonSet / StatefulSet)
  getWorkloadRevisions: async (namespace: string, name: string, kind: string): Promise<any[]> => {
    const plural = kind === 'Deployment' ? 'deployments' : kind === 'DaemonSet' ? 'daemonsets' : 'statefulsets'
    const { data } = await client.get(`/cluster/namespaces/${namespace}/${plural}/${name}/revisions`, OF_WINDOW)
    return data
  },

  // The pod templates of two kept revisions as a unified diff, no value in it (features.timelineDiff); from 0/absent = the
  // revision before `to`, to absent = the newest.
  getWorkloadRevisionDiff: async (namespace: string, name: string, kind: string, from?: number, to?: number): Promise<RevisionDiff> => {
    const params: Record<string, number> = {}
    if (from) params.from = from
    if (to) params.to = to
    const { data } = await client.get(`/cluster/namespaces/${namespace}/${workloadPlural(kind)}/${name}/revisions/diff`, { params })
    return data
  },

  rollbackWorkload: async (namespace: string, name: string, kind: string, revision: number, cluster?: string): Promise<void> => {
    const plural = kind === 'Deployment' ? 'deployments' : kind === 'DaemonSet' ? 'daemonsets' : 'statefulsets'
    await client.post(`/cluster/namespaces/${namespace}/${plural}/${name}/rollback`, { revision }, toCluster(cluster))
  },

  // The buttons of a Deployment, StatefulSet or DaemonSet (k8s-service workload_actions.go); a DaemonSet has no scale.
  // `cluster` names the cluster the call goes to (a bulk window names the one it opened on)
  restartWorkload: async (namespace: string, name: string, kind: string, cluster?: string): Promise<{ restarted_at: string }> => {
    const { data } = await client.post(`/cluster/namespaces/${namespace}/${workloadPlural(kind)}/${name}/restart`, undefined, cluster ? { params: { cluster } } : undefined)
    return data
  },

  scaleWorkload: async (namespace: string, name: string, kind: string, replicas: number, cluster?: string): Promise<{ previous: number; replicas: number }> => {
    const { data } = await client.patch(`/cluster/namespaces/${namespace}/${workloadPlural(kind)}/${name}/scale`, { replicas }, cluster ? { params: { cluster } } : undefined)
    return data
  },

  setWorkloadImage: async (namespace: string, name: string, kind: string, container: string, image: string, cluster?: string): Promise<{ container: string; previous: string; image: string; unchanged?: boolean }> => {
    const { data } = await client.patch(`/cluster/namespaces/${namespace}/${workloadPlural(kind)}/${name}/image`, { container, image }, toCluster(cluster))
    return data
  },

  // HPA
  getHPAs: async (namespace: string, forceRefresh = false): Promise<HPAInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/hpas`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllHPAs: async (forceRefresh = false): Promise<HPAInfo[]> => {
    const { data } = await client.get('/cluster/hpas/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeHPA: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/hpas/${name}/describe`)
    return data
  },

  deleteHPA: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/hpas/${name}`, toCluster(cluster))
  },

  // VPA
  getVPAs: async (namespace: string, forceRefresh = false): Promise<VPAInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/vpas`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllVPAs: async (forceRefresh = false): Promise<VPAInfo[]> => {
    const { data } = await client.get('/cluster/vpas/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeVPA: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/vpas/${name}/describe`)
    return data
  },

  deleteVPA: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/vpas/${name}`, toCluster(cluster))
  },

  // PDB
  getPDBs: async (namespace: string, forceRefresh = false): Promise<PDBInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/pdbs`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllPDBs: async (forceRefresh = false): Promise<PDBInfo[]> => {
    const { data } = await client.get('/cluster/pdbs/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describePDB: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/pdbs/${name}/describe`)
    return data
  },

  deletePDB: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/pdbs/${name}`, toCluster(cluster))
  },
}
