import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'
import { skipUnlessKit } from './kit-flag'

// The profile store reads of the dashboards module (features.profileStore) against scripts/kind-*.sh with
// deploy/kind/profiles-pyroscope.yaml and deploy/kind/profiles-values.yaml: a Pyroscope in the second cluster (`default`),
// profiled by an Alloy that scrapes it (pyroscope-self) and itself (alloy-self). The cluster `self` has no profile store:
// every route answers 404 there. On `default` the type and label lists, the flame graph and the top functions answer,
// the selector is held to the cluster, and a match on the scope's labels is a 400. Skipped while the feature is off.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const STORE_CLUSTER = 'default'
const NO_STORE_CLUSTER = 'self'
const TYPE = 'process_cpu:cpu:nanoseconds:cpu:nanoseconds'
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
  expect(res.ok(), `admin login: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

test.describe('profile store reads', () => {
  let admin = ''
  let on = false

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${STORE_CLUSTER}`, { headers: bearer(admin) })).json()
    on = !!features.profileStore?.enabled && features.profileStore.clusters?.includes(STORE_CLUSTER)
  })

  const get = (request: APIRequestContext, cluster: string, path: string) =>
    request.get(`/api/v1/obs/profiles/${path}${path.includes('?') ? '&' : '?'}cluster=${cluster}`, { headers: bearer(admin), failOnStatusCode: false })

  test('a cluster without a store is not found, and its features have no profile store', async ({ request }) => {
    skipUnlessKit('E2E_PROFILES', on ? '' : 'features.profileStore is off')
    for (const path of ['status', 'types', 'labels', `top?type=${TYPE}`, `render?type=${TYPE}`]) {
      expect((await get(request, NO_STORE_CLUSTER, path)).status(), path).toBe(404)
    }
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${NO_STORE_CLUSTER}`, { headers: bearer(admin) })).json()
    expect(features.profileStore?.clusters ?? []).not.toContain(NO_STORE_CLUSTER)
  })

  test('the types, labels, flame graph and top functions answer on the cluster that has a store', async ({ request }) => {
    skipUnlessKit('E2E_PROFILES', on ? '' : 'features.profileStore is off')
    const status = await (await get(request, STORE_CLUSTER, 'status')).json()
    expect(status.available).toBe(true)
    let types: { id: string }[] = []
    await expect
      .poll(async () => {
        types = (await (await get(request, STORE_CLUSTER, 'types?since=1h')).json()).types ?? []
        return types.map((t) => t.id)
      }, { timeout: 120_000 })
      .toContain(TYPE)
    const labels = (await (await get(request, STORE_CLUSTER, 'labels?since=1h')).json()).labels as string[]
    expect(labels).toContain('service_name')
    const top = await (await get(request, STORE_CLUSTER, `top?type=${TYPE}&service=pyroscope-self&since=1h&limit=5`)).json()
    expect(top.functions.length).toBeGreaterThan(0)
    expect(top.functions.length).toBeLessThanOrEqual(5)
    expect(top.effectiveQuery).toContain('cluster="kubeast-b"')
    const selfs = top.functions.map((f: { self: number }) => f.self)
    expect([...selfs].sort((a, b) => b - a)).toEqual(selfs)
    const render = await (await get(request, STORE_CLUSTER, `render?type=${TYPE}&service=pyroscope-self&since=1h`)).json()
    expect(render.levels.length).toBeGreaterThan(0)
    expect(JSON.stringify(render).length).toBeLessThanOrEqual(256 * 1024)
  })

  test('a match on the scope labels or a bad range is refused before the store is asked', async ({ request }) => {
    skipUnlessKit('E2E_PROFILES', on ? '' : 'features.profileStore is off')
    for (const path of [`top?type=${TYPE}&label=cluster=kubeast`, `top?type=${TYPE}&label=namespace=kube-system`, `top?type=a%20b`, `top?type=${TYPE}&since=48h`, 'top']) {
      expect((await get(request, STORE_CLUSTER, path)).status(), path).toBe(400)
    }
  })
})
