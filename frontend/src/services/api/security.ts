// Security API — RBAC objects: ServiceAccounts / Roles / RoleBindings
// / ClusterRoles / ClusterRoleBindings. PodSecurityPolicies are not
// served by the backend any more (deprecated upstream).

import { client } from './client'
import { toCluster } from './toCluster'
import type {
  ClusterRoleBindingInfo,
  ClusterRoleInfo,
  RoleBindingInfo,
  RoleInfo,
  ServiceAccountInfo,
} from './types'

export const securityApi = {
  // Whether the cluster lets the signed-in user do verb on resource
  // (SelfSubjectAccessReview — kubectl auth can-i). Empty namespace = every namespace, empty name = any object.
  canI: async (q: { verb: string; group: string; resource: string; subresource?: string; namespace?: string; name?: string }): Promise<boolean> => {
    const { data } = await client.get('/cluster/can-i', { params: { ...q, subresource: q.subresource || undefined, namespace: q.namespace || undefined, name: q.name || undefined } })
    return !!data?.allowed
  },

  // ServiceAccounts
  getServiceAccounts: async (namespace: string, forceRefresh = false): Promise<ServiceAccountInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/serviceaccounts`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllServiceAccounts: async (forceRefresh = false): Promise<ServiceAccountInfo[]> => {
    const { data } = await client.get('/cluster/serviceaccounts/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeServiceAccount: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/serviceaccounts/${name}/describe`)
    return data
  },

  deleteServiceAccount: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/serviceaccounts/${name}`, toCluster(cluster))
  },

  // Roles
  getRoles: async (namespace: string, forceRefresh = false): Promise<RoleInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/roles`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllRoles: async (forceRefresh = false): Promise<RoleInfo[]> => {
    const { data } = await client.get('/cluster/roles/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeRole: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/roles/${name}/describe`)
    return data
  },

  deleteRole: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/roles/${name}`, toCluster(cluster))
  },

  // RoleBindings
  getRoleBindings: async (namespace: string, forceRefresh = false): Promise<RoleBindingInfo[]> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/rolebindings`, {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  getAllRoleBindings: async (forceRefresh = false): Promise<RoleBindingInfo[]> => {
    const { data } = await client.get('/cluster/rolebindings/all', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeRoleBinding: async (namespace: string, name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/namespaces/${namespace}/rolebindings/${name}/describe`)
    return data
  },

  deleteRoleBinding: async (namespace: string, name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/namespaces/${namespace}/rolebindings/${name}`, toCluster(cluster))
  },

  // ClusterRoles
  getClusterRoles: async (forceRefresh = false): Promise<ClusterRoleInfo[]> => {
    const { data } = await client.get('/cluster/clusterroles', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeClusterRole: async (name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/clusterroles/${name}/describe`)
    return data
  },

  deleteClusterRole: async (name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/clusterroles/${name}`, toCluster(cluster))
  },

  // ClusterRoleBindings
  getClusterRoleBindings: async (forceRefresh = false): Promise<ClusterRoleBindingInfo[]> => {
    const { data } = await client.get('/cluster/clusterrolebindings', {
      params: { force_refresh: forceRefresh },
    })
    return data
  },

  describeClusterRoleBinding: async (name: string): Promise<any> => {
    const { data } = await client.get(`/cluster/clusterrolebindings/${name}/describe`)
    return data
  },

  deleteClusterRoleBinding: async (name: string, cluster?: string): Promise<void> => {
    await client.delete(`/cluster/clusterrolebindings/${name}`, toCluster(cluster))
  },
}
