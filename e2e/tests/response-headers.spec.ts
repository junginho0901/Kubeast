import { test, expect, type APIResponse } from '@playwright/test'

// The headers the gateway sends (helm/kubeast/files/nginx.conf), read as the browser gets them: the SPA's page and
// files, an API answer of each service, and nginx's own answers. No session: every API answer here is a refusal.
test.use({ storageState: { cookies: [], origins: [] } })

const API_REFUSALS = [
  { service: 'auth-service', path: '/api/v1/auth/me' },
  { service: 'k8s-service', path: '/api/v1/cluster/overview' },
  { service: 'session-service', path: '/api/v1/sessions' },
  // 401 from ai-service, or the gateway's JSON 503 when ai.enabled is off
  { service: 'ai-service', path: '/api/v1/ai/tool-approvals' },
  // the timeline's changes, the narrowing and a node's neighbours: refused before their switches are read
  { service: 'k8s-service', path: '/api/v1/cluster/timeline/changes' },
  { service: 'k8s-service', path: '/api/v1/cluster/namespaces/default/timeline/changes' },
  { service: 'k8s-service', path: '/api/v1/cluster/namespaces/default/anomalies' },
  { service: 'k8s-service', path: '/api/v1/cluster/nodes/any/neighbors' },
]

function header(res: APIResponse, name: string): string {
  return res.headersArray().filter((h) => h.name.toLowerCase() === name).map((h) => h.value).join(', ')
}

async function expectPageHeaders(res: APIResponse, what: string) {
  const csp = header(res, 'content-security-policy')
  expect(csp, what).toContain("script-src 'self' 'wasm-unsafe-eval';")
  expect(csp, what).toContain("frame-ancestors 'none'")
  expect(csp, what).toContain("base-uri 'none'")
  expect(csp, what).toContain("object-src 'none'")
  expect(header(res, 'x-content-type-options'), what).toBe('nosniff')
  expect(header(res, 'x-frame-options'), what).toBe('DENY')
  expect(header(res, 'referrer-policy'), what).toBe('same-origin')
  expect(header(res, 'strict-transport-security'), what).toBe('max-age=63072000; includeSubDomains')
}

test.describe('response headers through the gateway', () => {
  test('the SPA page and its files carry the page headers and keep the frontend caching', async ({ request }) => {
    const page = await request.get('/')
    expect(page.status()).toBe(200)
    await expectPageHeaders(page, '/')
    expect(header(page, 'cache-control')).not.toContain('no-store')

    const asset = (await page.text()).match(/\/assets\/[^"']+\.js/)?.[0]
    test.skip(!asset, 'the page names no built file under /assets/ (not the built SPA)')
    const file = await request.get(asset as string)
    expect(file.status()).toBe(200)
    await expectPageHeaders(file, asset as string)
    expect(header(file, 'cache-control')).toContain('immutable')
    expect(header(file, 'cache-control')).not.toContain('no-store')
  })

  test('an API refusal of each service is JSON with the page headers and no-store', async ({ request }) => {
    for (const { service, path } of API_REFUSALS) {
      const res = await request.get(path)
      const what = `${service} ${path}`
      expect([401, 503], what).toContain(res.status())
      expect(header(res, 'content-type'), what).toMatch(/^application\/json\b/)
      expect(typeof (await res.json()).detail, what).toBe('string')
      expect(header(res, 'cache-control'), what).toBe('no-store')
      await expectPageHeaders(res, what)
    }
  })

  test("nginx's own answers carry the page headers, and no-store only under /api/", async ({ request }) => {
    const internal = await request.get('/api/v1/auth/internal/anything')
    expect(internal.status()).toBe(404)
    await expectPageHeaders(internal, '/api/v1/auth/internal/')
    expect(header(internal, 'cache-control')).toBe('no-store')

    // a path under /api/ that no location routes is the gateway's JSON 404, not the SPA's page with 200
    const unrouted = await request.get('/api/v1/prometheus/api/v1/query')
    expect(unrouted.status()).toBe(404)
    expect(header(unrouted, 'content-type')).toMatch(/^application\/json\b/)
    expect(typeof (await unrouted.json()).detail).toBe('string')
    await expectPageHeaders(unrouted, '/api/v1/prometheus/api/v1/query')
    expect(header(unrouted, 'cache-control')).toBe('no-store')

    const health = await request.get('/healthz')
    expect(health.status()).toBe(200)
    await expectPageHeaders(health, '/healthz')
    expect(header(health, 'cache-control')).toBe('')
  })
})
