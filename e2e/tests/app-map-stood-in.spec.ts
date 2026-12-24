import { test, expect, type Page } from '@playwright/test'
import { CLUSTER, login, moduleOff } from './dashboards-ui-support'

// The App map (/app-map): the app in the middle with its callers and callees (A1), a pod held to see which peer pods it talked to (A2) and the
// Zones and nodes tab with the share of connections that cross a zone (DM1). A kind cluster has no call graph (trace service-graph metrics),
// no Hubble Relay and no zone labels, so every answer here is STOOD IN in the browser (page.route): the shapes are the server's own
// (services/k8s-service-go/internal/callgraph End and Edge, services/pkg ResourceGraph nodes and edges, netflows groups with nodes=1 and
// /cluster/nodes labels). What these tests prove is what the screen draws of such answers, not that a cluster gives them. Nothing is
// written anywhere. It skips with the reason where the dashboards module is off. Written, not run in this wave.

const NS = 'e2e-shop'
const id = (kind: string, name: string) => `${kind}/${NS}/${name}`
const end = (kind: string, name: string) => ({ id: id(kind, name), namespace: NS, kind, name })

const node = (kind: string, name: string, extra: Record<string, unknown> = {}) => ({ id: id(kind, name), kind, name, namespace: NS, status: 'Running', health: 'ok', ...extra })
const GRAPH = {
  nodes: [
    node('Deployment', 'web', { ready: '2/2' }),
    node('ReplicaSet', 'web-rs'),
    node('Pod', 'web-p1', { nodeName: 'node-a' }),
    node('Pod', 'web-p2', { nodeName: 'node-a' }),
  ],
  edges: [
    { source: id('Deployment', 'web'), target: id('ReplicaSet', 'web-rs'), type: 'owns' },
    { source: id('ReplicaSet', 'web-rs'), target: id('Pod', 'web-p1'), type: 'owns' },
    { source: id('ReplicaSet', 'web-rs'), target: id('Pod', 'web-p2'), type: 'owns' },
  ],
  calls: {
    available: true,
    sources: [{ source: 'traces', read: true }],
    paths: [],
    suspects: [],
    edges_total: 2,
    edges: [
      { from: end('Deployment', 'gateway'), to: end('Deployment', 'web'), sources: ['traces'], requests: 100, errors: 5, error_ratio: 0.05, p90_ms: 120 },
      { from: end('Deployment', 'web'), to: end('Deployment', 'db'), sources: ['traces'], requests: 50, errors: 0, error_ratio: 0, p90_ms: 8 },
    ],
  },
}

const flowEnd = (pod: string, kind: string, name: string, nodeName: string) => ({ namespace: NS, pod, workload: { kind, name }, node: nodeName })
const FLOWS = {
  cluster: CLUSTER, mode: 'hubble', provider: 'hubble', namespace: NS, kind: 'Deployment', name: 'web', since: '15m', flows: [],
  groups: [
    // web-p1 on node-a talks to db-0 on node-b (another zone); web-p2 on node-a talks to db-1 on node-a (the same zone)
    { source: flowEnd('web-p1', 'Deployment', 'web', 'node-a'), destination: flowEnd('db-0', 'Deployment', 'db', 'node-b'), observed: ['egress'], verdict: 'FORWARDED', count: 3, replies: 0, first: '2026-12-20T00:00:00Z', last: '2026-12-20T00:01:00Z' },
    { source: flowEnd('web-p2', 'Deployment', 'web', 'node-a'), destination: flowEnd('db-1', 'Deployment', 'db', 'node-a'), observed: ['egress'], verdict: 'FORWARDED', count: 2, replies: 0, first: '2026-12-20T00:00:00Z', last: '2026-12-20T00:01:00Z' },
  ],
}
const NODES = [
  { name: 'node-a', labels: { 'topology.kubernetes.io/zone': 'zone-a' } },
  { name: 'node-b', labels: { 'topology.kubernetes.io/zone': 'zone-b' } },
]

async function standIn(page: Page) {
  await page.route(/\/api\/v1\/cluster\/features(\?|$)/, async (route) => {
    const res = await route.fetch()
    const f = await res.json()
    await route.fulfill({ response: res, json: { ...f, networkFlows: { enabled: true, clusters: [CLUSTER], providers: { [CLUSTER]: 'hubble' } } } })
  })
  await page.route(new RegExp(`/api/v1/cluster/namespaces/${NS}/resource-graph(\\?|$)`), (route) => route.fulfill({ json: GRAPH }))
  await page.route(new RegExp(`/api/v1/cluster/namespaces/${NS}/networkflows(\\?|$)`), (route) => route.fulfill({ json: FLOWS }))
  await page.route(/\/api\/v1\/cluster\/nodes(\?|$)/, (route) => route.fulfill({ json: NODES }))
}

const ADDRESS = `/app-map?${new URLSearchParams({ cluster: CLUSTER, namespace: NS, kind: 'Deployment', name: 'web' })}`

test.describe('App map (answers stood in: a kind cluster has no call graph, no Hubble and no zones)', () => {
  let skip = ''
  test.beforeAll(async ({ request }) => { skip = await moduleOff(request, await login(request)) })
  test.beforeEach(() => { test.skip(!!skip, skip) })

  test('A1 · the app is in the middle with its caller on one side, its callee on the other and its pods under it', async ({ page }) => {
    await standIn(page)
    await page.goto(ADDRESS)
    await expect(page.getByTestId('app-map-columns')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('app-map-callers')).toHaveAttribute('data-count', '1')
    await expect(page.getByTestId('app-map-callers')).toContainText('gateway')
    await expect(page.getByTestId('app-map-callers')).toContainText('100')
    await expect(page.getByTestId('app-map-callees')).toHaveAttribute('data-count', '1')
    await expect(page.getByTestId('app-map-callees')).toContainText('db')
    await expect(page.getByTestId('app-map-center')).toContainText('web')
    await expect(page.getByTestId('app-map-pod')).toHaveCount(2)
    // no connection is read until the button is pressed
    await expect(page.getByTestId('app-map-peer-pods')).toHaveCount(0)
  })

  test('A2 · after Show connections, holding a pod lights the peer pods it talked to and dims the others', async ({ page }) => {
    await standIn(page)
    await page.goto(ADDRESS)
    await expect(page.getByTestId('app-map-pod')).toHaveCount(2, { timeout: 30_000 })
    await page.getByTestId('app-map-conn-ask').click()
    await expect(page.getByTestId('app-map-conn-count')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('app-map-conn-sample')).toBeVisible()
    const peers = page.getByTestId('app-map-peer-pods').locator('li[data-lit]')
    await expect(peers).toHaveCount(2)

    await page.getByTestId('app-map-pod-button').filter({ hasText: 'web-p1' }).click()
    await expect(page.getByTestId('app-map-pod').filter({ hasText: 'web-p1' })).toHaveAttribute('data-lit', 'true')
    await expect(page.getByTestId('app-map-pod').filter({ hasText: 'web-p2' })).toHaveAttribute('data-lit', 'false')
    await expect(peers.filter({ hasText: 'db-0' })).toHaveAttribute('data-lit', 'true')
    await expect(peers.filter({ hasText: 'db-1' })).toHaveAttribute('data-lit', 'false')

    await page.getByTestId('app-map-conn-clear').click()
    await expect(page.getByTestId('app-map-pod').filter({ hasText: 'web-p2' })).toHaveAttribute('data-lit', 'true')
  })

  test('DM1 · the Zones and nodes tab reads the connections with the nodes and names the zones of both ends', async ({ page }) => {
    await standIn(page)
    const asked: string[] = []
    page.on('request', (r) => { if (/\/networkflows\?/.test(r.url())) asked.push(r.url()) })
    await page.goto(`${ADDRESS}&view=zones`)
    await expect(page.getByTestId('app-map-zones-idle')).toBeVisible({ timeout: 30_000 })
    expect(asked, 'nothing is read before the press').toEqual([])
    await page.getByTestId('app-map-conn-ask').click()
    await expect(page.getByTestId('app-map-zones-summary')).toBeVisible({ timeout: 20_000 })
    expect(asked.length).toBe(1)
    expect(new URL(asked[0]).searchParams.get('nodes')).toBe('1')
    // each side draws its own zone boxes: the app's pods sit in zone-a; the peers in zone-a (db-1) and zone-b (db-0)
    await expect(page.getByTestId('app-map-zone')).toHaveCount(3)
    await expect(page.locator('[data-testid="app-map-zone"][data-zone="zone-a"]')).toHaveCount(2)
    await expect(page.locator('[data-testid="app-map-zone"][data-zone="zone-b"]')).toHaveCount(1)
    await expect(page.getByTestId('app-map-zones')).toContainText('zone-a')
    await expect(page.getByTestId('app-map-zones')).toContainText('zone-b')
  })
})
