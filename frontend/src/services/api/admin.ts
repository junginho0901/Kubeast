// Admin API — user / organization / role / audit-log management.
// All endpoints under /api/v1/auth/admin/* require admin role on the
// auth-service. End-user-facing auth (login/me/changePassword) lives
// in auth.ts.

import { client } from './client'
import type {
  AdminOrganization,
  AdminResetPasswordResponse,
  AIUsageQuery,
  AIUsageResponse,
  AuditAnchor,
  AuditIntegrityStatus,
  AuditLogFilter,
  AuditLogListResponse,
  AuditVerifyReport,
  BulkRoleAnswer,
  BulkCreateAnswer,
  DormantAccountsConfig,
  Member,
  Organization,
  RoleWithDetails,
  TeamMember,
} from './types'

// One user's grant on a cluster — the per-cluster access list (inverse of
// getUserClusterRoles).
export interface ClusterUserRole {
  user_id: string
  name: string
  email: string
  role: string
  // Set for a temporary grant (approved access request): when it ends.
  expires_at?: string
  // A namespace-scoped grant's list; absent = the whole cluster.
  namespaces?: string[]
  // Stored addons (utils/clusterAddons), in effect or not; older servers omit it.
  addons?: string[] | null
}

// One of a user's grants, with its scope and expiry (GET …/cluster-grants).
export interface UserClusterGrant {
  cluster_id: string
  role: string
  expires_at?: string
  namespaces?: string[]
  addons?: string[] | null
}

// GET /auth/admin/users answers at most 200 users a page, newest first, with no total and no next-page mark,
// so every user is read page by page until a page comes back empty (a short page is not taken as the end).
// A user listed twice (one made while reading) is kept once; a full page with no new user means the offset
// was not applied, and that is an error rather than a short list.
export const ADMIN_USERS_PAGE = 200

export async function readAllUsers(fetchPage: (offset: number) => Promise<Member[]>): Promise<Member[]> {
  const seen = new Set<string>()
  const out: Member[] = []
  let offset = 0
  for (;;) {
    const page = await fetchPage(offset)
    if (page.length === 0) return out
    const before = out.length
    for (const u of page) {
      if (seen.has(u.id)) continue
      seen.add(u.id)
      out.push(u)
    }
    if (out.length === before) throw new Error('The user list did not move past offset ' + offset)
    offset += page.length
  }
}

export const adminApi = {
  adminCreateOrganization: async (type: 'team', name: string): Promise<Organization> => {
    const { data } = await client.post('/auth/admin/organizations', { type, name })
    return data
  },

  adminListOrganizations: async (): Promise<AdminOrganization[]> => {
    const { data } = await client.get('/auth/admin/organizations', { params: { type: 'all' } })
    return Array.isArray(data) ? data : []
  },

  adminTeamMembers: async (id: number): Promise<TeamMember[]> => {
    const { data } = await client.get(`/auth/admin/organizations/${id}/members`)
    return Array.isArray(data) ? data : []
  },

  adminDeleteOrganization: async (id: number): Promise<void> => {
    await client.delete(`/auth/admin/organizations/${id}`)
  },

  adminCreateUser: async (request: { name: string; email: string; password: string; role_id: number; team?: string; must_change_password?: boolean }): Promise<Member> => {
    const { data } = await client.post('/auth/admin/users', request)
    return data
  },

  // The list when everyone changed; { updated, failed } with 207 when someone did not.
  adminBulkUpdateRole: async (userIds: string[], roleId: number): Promise<Member[] | BulkRoleAnswer> => {
    const { data } = await client.patch('/auth/admin/users/bulk-role', { user_ids: userIds, role_id: roleId })
    return data
  },

  // 200 when everyone was created, 207 when someone was not; a failed write that left nobody created is 500 with the same lists.
  adminBulkCreateUsers: async (users: Array<{ name: string; email: string; password: string; role_id: number; team?: string; must_change_password?: boolean }>): Promise<BulkCreateAnswer> => {
    const { data } = await client.post('/auth/admin/users/bulk', { users })
    return data
  },

  adminListUsers: async (params?: { limit?: number; offset?: number }): Promise<Member[]> => {
    const { data } = await client.get('/auth/admin/users', { params })
    if (!Array.isArray(data)) throw new Error('Invalid users response')
    return data as Member[]
  },

  // Every user (counts per team and role, the user pickers): see readAllUsers.
  adminListAllUsers: (): Promise<Member[]> =>
    readAllUsers((offset) => adminApi.adminListUsers({ limit: ADMIN_USERS_PAGE, offset })),

  adminUpdateUserRole: async (userId: string, roleId: number): Promise<Member> => {
    const { data } = await client.patch(`/auth/admin/users/${userId}`, { role_id: roleId })
    return data
  },

  adminUpdateUser: async (
    userId: string,
    payload: { name?: string; team?: string; role_id?: number },
  ): Promise<Member> => {
    const { data } = await client.patch(`/auth/admin/users/${userId}`, payload)
    return data
  },

  adminResetUserPassword: async (userId: string): Promise<AdminResetPasswordResponse> => {
    const { data } = await client.post(`/auth/admin/users/${userId}/reset-password`)
    return data
  },

  adminDeleteUser: async (userId: string): Promise<void> => {
    await client.delete(`/auth/admin/users/${userId}`)
  },

  // Dormant accounts: clears the dormant lock and the password lock.
  adminUnlockUser: async (userId: string): Promise<Member> => {
    const { data } = await client.post(`/auth/admin/users/${userId}/unlock`)
    return data
  },

  // One sweep now (the sweeper also runs on its own schedule).
  adminDormantSweep: async (): Promise<{ cutoff: string; locked: number; users: string[] }> => {
    const { data } = await client.post('/auth/admin/dormant-accounts/sweep')
    return data
  },

  getDormantAccountsConfig: async (): Promise<DormantAccountsConfig> => {
    const { data } = await client.get('/auth/dormant-accounts/config')
    return { enabled: !!data?.enabled, days: Number(data?.days) || 0, exempt_admins: !!data?.exempt_admins }
  },

  // Audit log integrity (hash chain + S3 anchors): the chain state, one
  // verification (no range = since the last anchor) and one anchor now.
  getAuditIntegrity: async (): Promise<AuditIntegrityStatus> => {
    const { data } = await client.get('/auth/admin/audit/integrity')
    return data
  },

  adminAuditVerify: async (body: { from_seq?: number; to_seq?: number; anchors?: boolean } = {}): Promise<AuditVerifyReport> => {
    const { data } = await client.post('/auth/admin/audit/integrity/verify', body)
    return data
  },

  adminAuditAnchor: async (): Promise<AuditAnchor> => {
    const { data } = await client.post('/auth/admin/audit/integrity/anchor')
    return data
  },

  // Per-cluster role grants (step 08/12). GET returns { clusterID: roleName }.
  // Grants apply on the user's NEXT login (token re-issue).
  getUserClusterRoles: async (userId: string): Promise<Record<string, string>> => {
    const { data } = await client.get(`/auth/admin/users/${userId}/cluster-roles`)
    return data && typeof data === 'object' ? data : {}
  },

  // namespaces limits the grant to those namespaces (at most 50); omitted or
  // empty = the whole cluster.
  setUserClusterRole: async (userId: string, clusterId: string, role: string, namespaces?: string[]): Promise<{ addons?: string[] | null }> => {
    const { data } = await client.put(`/auth/admin/users/${userId}/cluster-roles/${clusterId}`, { role, namespaces: namespaces ?? [] })
    return data ?? {}
  },

  // Replaces the addons of a grant; [] removes all. The user signs in again.
  setUserClusterAddons: async (userId: string, clusterId: string, addons: string[]): Promise<void> => {
    await client.put(`/auth/admin/users/${userId}/cluster-addons/${clusterId}`, { addons })
  },

  getUserClusterGrants: async (userId: string): Promise<UserClusterGrant[]> => {
    const { data } = await client.get(`/auth/admin/users/${userId}/cluster-grants`)
    return Array.isArray(data) ? data : []
  },

  removeUserClusterRole: async (userId: string, clusterId: string): Promise<void> => {
    await client.delete(`/auth/admin/users/${userId}/cluster-roles/${clusterId}`)
  },

  // Per-cluster access list (inverse view): the users granted a role on a
  // cluster. Global admins are not listed (they reach every cluster via "*").
  getClusterUserRoles: async (clusterId: string): Promise<ClusterUserRole[]> => {
    const { data } = await client.get(`/auth/admin/clusters/${clusterId}/user-roles`)
    return Array.isArray(data) ? data : []
  },

  // Roles
  listRoles: async (): Promise<RoleWithDetails[]> => {
    const { data } = await client.get('/auth/roles')
    return Array.isArray(data) ? data : []
  },

  listPermissions: async (): Promise<Array<{ category: string; permissions: Array<{ key: string; description: string }> }>> => {
    const { data } = await client.get('/auth/permissions')
    return Array.isArray(data) ? data : []
  },

  adminCreateRole: async (request: { name: string; description: string; permissions: string[] }): Promise<RoleWithDetails> => {
    const { data } = await client.post('/auth/admin/roles', request)
    return data
  },

  adminUpdateRole: async (id: number, request: { name: string; description: string; permissions: string[] }): Promise<RoleWithDetails> => {
    const { data } = await client.put(`/auth/admin/roles/${id}`, request)
    return data
  },

  adminDeleteRole: async (id: number): Promise<void> => {
    await client.delete(`/auth/admin/roles/${id}`)
  },

  // Audit Logs
  adminListAuditLogs: async (params?: AuditLogFilter): Promise<AuditLogListResponse> => {
    // cluster is a filter here: "All" must not become the selected cluster the client adds by default
    const { data } = await client.get('/auth/admin/audit-logs', { params: { ...params, cluster: params?.cluster ?? '' } })
    return {
      total: data?.total ?? 0,
      items: Array.isArray(data?.items) ? data.items : [],
      as_of: typeof data?.as_of === 'number' ? data.as_of : undefined,
      export_limit: typeof data?.export_limit === 'number' ? data.export_limit : undefined,
    }
  },

  // AI usage — chat and alert investigation audit records aggregated per user/model/cluster.
  adminAIUsage: async (params?: AIUsageQuery): Promise<AIUsageResponse> => {
    const { data } = await client.get('/auth/admin/ai-usage', { params })
    return {
      since: data?.since ?? '',
      until: data?.until ?? '',
      group: data?.group ?? 'user',
      rows: Array.isArray(data?.rows) ? data.rows : [],
      limit: typeof data?.limit === 'number' ? data.limit : null,
      truncated: data?.truncated === true,
      totals: data?.totals ?? null,
      feedback: Array.isArray(data?.feedback) ? data.feedback : [],
      feedback_failed: data?.feedback_failed === true,
    }
  },
}
