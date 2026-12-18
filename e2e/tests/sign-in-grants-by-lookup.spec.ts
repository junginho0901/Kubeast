import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'

// A person whose grants do not fit the 4 KB a browser keeps of a cookie still signs in: the sign-in token then holds none
// of them and every service takes them from auth-service's token-version answer. The grants here are as many as the
// catalog has (a custom role naming each key of the cluster side of it), on a cluster the install has. The spec reads
// what the token grants through the server (/auth/me and the cluster list), as every reader does; how the claims are
// written is the server's to change. Fifty clusters, which the size tests of auth-service hold, cannot be registered
// here: a cluster must answer to be registered.

test.use({ storageState: { cookies: [], origins: [] } })

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const CLUSTER = 'default'
const PW = 'E2e-grants-by-lookup1!'
const stamp = () => Date.now().toString(36)
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()} ${await res.text()}`).toBeTruthy()
  return sessionToken(res)
}

test('a person holding every key of the catalog on a cluster signs in, and what they hold is read from the server', async ({ request }) => {
  test.setTimeout(120_000)
  const admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
  const catalog = (await (await request.get('/api/v1/auth/permissions', { headers: bearer(admin) })).json()) as Array<{ permissions: Array<{ key: string }> }>
  // the keys a cluster grant can carry: the admin pages' keys are global and stay with the account role
  const keys = catalog.flatMap((c) => c.permissions.map((p) => p.key)).filter((k) => !k.startsWith('admin.'))
  expect(keys.length, 'the catalog has many keys').toBeGreaterThan(100)

  const roleName = `e2e-everything-${stamp()}`
  const made = await request.post('/api/v1/auth/admin/roles', { headers: bearer(admin), data: { name: roleName, permissions: keys } })
  expect(made.status(), `role: ${await made.text()}`).toBe(201)
  const roleId = (await made.json()).id as number
  const email = `e2e-grants-${stamp()}@example.com`
  let userId = ''
  try {
    const roles = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
    const member = (Array.isArray(roles) ? roles : roles.roles || roles.items || []).find((r: { name: string }) => r.name === 'Member')
    const created = await request.post('/api/v1/auth/admin/users', { headers: bearer(admin), data: { name: 'E2E grants', email, password: PW, role_id: member.id } })
    expect(created.status(), `user: ${await created.text()}`).toBe(201)
    userId = (await created.json()).id as string
    const put = await request.put(`/api/v1/auth/admin/users/${userId}/cluster-roles/${CLUSTER}`, { headers: bearer(admin), data: { role: roleName } })
    expect(put.status(), `grant: ${await put.text()}`).toBe(200)

    const token = await login(request, email, PW)
    expect(token.length, 'the sign-in token stays under what a cookie keeps').toBeLessThan(3800)

    const me = await (await request.get('/api/v1/auth/me', { headers: bearer(token) })).json()
    expect(Object.keys(me.permissions_matrix)).toEqual([CLUSTER])
    expect(me.permissions_matrix[CLUSTER].length).toBe(keys.length)
    expect(me.cluster_roles).toEqual({ [CLUSTER]: roleName })

    // a service that is not auth-service reads the same grants: the cluster the person holds is theirs, another is not
    const reachable = await (await request.get('/api/v1/clusters?accessibleOnly=true', { headers: bearer(token) })).json()
    expect(reachable.items.map((c: { id: string }) => c.id)).toContain(CLUSTER)
    const other = await request.get('/api/v1/namespaces?cluster=self', { headers: { Authorization: `Bearer ${token}` }, failOnStatusCode: false })
    expect(other.status(), 'a cluster the person holds no grant on').toBe(403)

    // the grant is revoked at the next read (the token's version moved), not at the token's end
    expect((await request.delete(`/api/v1/auth/admin/users/${userId}/cluster-roles/${CLUSTER}`, { headers: bearer(admin) })).ok()).toBeTruthy()
    const after = await request.get('/api/v1/auth/me', { headers: bearer(token), failOnStatusCode: false })
    expect([200, 401]).toContain(after.status())
    if (after.status() === 200) expect(Object.keys((await after.json()).permissions_matrix)).toEqual([])
  } finally {
    if (userId) await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: bearer(admin), failOnStatusCode: false })
    await request.delete(`/api/v1/auth/admin/roles/${roleId}`, { headers: bearer(admin), failOnStatusCode: false })
  }
})
