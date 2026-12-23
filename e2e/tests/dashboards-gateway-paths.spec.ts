import http from 'node:http'
import https from 'node:https'
import { test, expect, type APIRequestContext } from '@playwright/test'
import { bearer, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// Paths of the dashboards API through the real gateway (nginx), written the way a client library would not: a client
// such as fetch resolves `..` and `.` before it sends, so these go out as raw request lines over node:http. The gateway
// picks a location from the path it has decoded and normalised, and dashboards-service's location passes the request
// line on as written (no URI on its proxy_pass), so the service must refuse what is not one id and never answer for
// another route. The service's own unit tests hold the shapes (internal/api, a dashboard's id is a UUID, a version a
// number); this holds what the gateway does to them: no 5xx, no answer of another service, and no way past the sign-in.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER and skips with the reason otherwise. The
// dashboard it makes is removed at the end.

const base = new URL(process.env.E2E_BASE_URL || 'http://localhost:30080')

interface Raw { status: number; body: string }

function raw(path: string, token: string | null): Promise<Raw> {
  const lib = base.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = lib.request({
      host: base.hostname,
      port: base.port || (base.protocol === 'https:' ? 443 : 80),
      method: 'GET',
      path,
      headers: { 'X-Requested-With': 'XMLHttpRequest', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }, (res) => {
      const parts: Buffer[] = []
      res.on('data', (c: Buffer) => parts.push(c))
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(parts).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
}

// Written with the id of the dashboard the test made, so a case that lands on it shows as 200 with that id.
const cases = (id: string) => [
  { name: 'an encoded slash and dots climbing out', path: '/api/v1/dashboards/%2F..%2F..%2Fcluster%2Ffeatures', only: [400, 404] },
  // The gateway decodes these and resolves the dots before it picks a location, so they are the console's
  // /api/v1/cluster/features: what the person gets is what that route gives them written plainly, no more.
  { name: 'an encoded dot-dot as one segment', path: '/api/v1/dashboards/%2e%2e%2fcluster%2ffeatures', elsewhere: '/api/v1/cluster/features' },
  { name: 'a dot-dot segment after the id', path: `/api/v1/dashboards/${id}/..%2F..%2Fcluster%2Ffeatures`, elsewhere: '/api/v1/cluster/features' },
  { name: 'an encoded slash inside the id', path: `/api/v1/dashboards/${id.slice(0, 8)}%2F${id.slice(9)}`, only: [400, 404] },
  { name: 'an id with a trailing encoded dot-dot', path: `/api/v1/dashboards/${id}%2F..`, only: [400, 404] },
  { name: 'a version that is not a number', path: `/api/v1/dashboards/${id}/versions/1%2F..%2F2`, only: [400, 404] },
  // The gateway picks the dashboards location for these and passes the request line on as written, which the
  // service (a router that does not normalise) does not know: 404.
  { name: 'a dot-dot segment out of the module and back in', path: `/api/v1/dashboards/../dashboards/${id}`, only: [404] },
  { name: 'a single-dot segment before the id', path: `/api/v1/dashboards/./${id}`, only: [404] },
  { name: 'a double slash before the id', path: `/api/v1/dashboards//${id}`, only: [404] },
  { name: 'a double slash after the module prefix', path: `/api/v1//dashboards/${id}`, only: [404] },
] as { name: string; path: string; only?: number[]; elsewhere?: string }[]

test.describe('dashboards API paths through the gateway', () => {
  let admin = ''
  let skip = ''
  let id = ''

  test.beforeAll(async ({ request }: { request: APIRequestContext }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const made = await createDashboard(request, admin, dashboardOf(`e2e-gw-paths-${stamp()}`, 'E2E gateway paths', {
      time: { from: 'now-1h', to: 'now' },
      panels: { a: { kind: 'timeseries', title: 'A', queries: [prom('A', 'vector(1)')] } },
      layout: { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 8 }] },
    }), 'e2e gateway paths')
    id = made.id
  })

  test.afterAll(async ({ request }: { request: APIRequestContext }) => {
    if (id) await removeDashboard(request, admin, id)
  })

  test('the plain path reads the dashboard (the baseline the others are held to)', async () => {
    test.skip(!!skip, skip)
    const r = await raw(`/api/v1/dashboards/${id}`, admin)
    expect(r.status).toBe(200)
    expect(r.body).toContain(id)
  })

  test('a path that is not one id is refused, or is the same read, and never another route\'s answer', async () => {
    test.skip(!!skip, skip)
    for (const c of cases(id)) {
      const r = await raw(c.path, admin)
      const label = `${c.name}: ${c.path} -> ${r.status}`
      expect(r.status, label).toBeLessThan(500)
      if (c.elsewhere) {
        // the same answer as the route written plainly, by status
        const plain = await raw(c.elsewhere, admin)
        expect(r.status, label).toBe(plain.status)
        continue
      }
      // another service's route (the features of the cluster, the console's lists) answers JSON with these keys
      expect(r.body, label).not.toContain('"modules"')
      expect(r.body, label).not.toContain('"namespaces"')
      if (c.only) expect(c.only, label).toContain(r.status)
    }
  })

  test('no such path gets past the sign-in', async () => {
    test.skip(!!skip, skip)
    for (const c of cases(id)) {
      const r = await raw(c.path, null)
      expect([400, 401, 404], `${c.name}: ${c.path} -> ${r.status}`).toContain(r.status)
    }
  })
})
