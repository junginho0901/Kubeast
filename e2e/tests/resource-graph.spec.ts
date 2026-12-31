import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// Cluster → Resource Graph (React Flow + ELK layout) on the dev cluster itself:
// the graph renders with its minimap and controls, namespace grouping keeps every
// resource inside a group container, and a node click opens the resource drawer.
// A Read user gets the graph without the kinds Kubernetes refuses them, also right
// after an admin's answer was cached.
const DRAWER = '[data-testid="resource-drawer"]'
const NODES = '.react-flow__node'

const EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const PASSWORD = process.env.E2E_USER_PASSWORD || ''
const READER_PW = 'E2e-graph-read1!'
const NS = 'kubeast'

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
  const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-resource-graph-')), 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

async function login(request: APIRequestContext, email: string, password: string): Promise<string> {
  const res = await request.post('/api/v1/auth/login', { data: { email, password } })
  expect(res.ok(), `login ${email}: ${res.status()}`).toBeTruthy()
  return sessionToken(res)
}

// A throwaway Member with the Read role on `self`; the caller deletes it.
async function createReader(request: APIRequestContext, admin: string, email: string): Promise<string> {
  const raw = await (await request.get('/api/v1/auth/roles', { headers: bearer(admin) })).json()
  const member = (Array.isArray(raw) ? raw : raw.roles || raw.items || []).find((r: { name: string }) => r.name.toLowerCase() === 'member')
  const res = await request.post('/api/v1/auth/admin/users', {
    headers: bearer(admin),
    data: { name: 'E2E graph reader', email, password: READER_PW, role_id: member.id },
  })
  expect(res.status(), `create ${email}`).toBe(201)
  const id = madeUser((await res.json()).id, bearer(admin))
  const granted = await request.put(`/api/v1/auth/admin/users/${id}/cluster-roles/self`, { headers: bearer(admin), data: { role: 'Read' } })
  expect(granted.ok(), 'grant Read on self').toBeTruthy()
  return id
}

type Graph = { nodes: { kind: string; name: string }[]; forbidden_kinds?: string[] }
const secretNames = (g: Graph) => g.nodes.filter((n) => n.kind === 'Secret').map((n) => n.name).sort()

async function box(l: Locator) {
  const b = await l.boundingBox()
  if (!b) throw new Error('element has no box')
  return b
}

type Box = { x: number; y: number; width: number; height: number }
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

// The graph draws only the picked namespaces (?namespace= picks them, the old topology
// links use it); both of these always exist on the dev cluster.
async function openGraph(page: Page) {
  await page.goto('/cluster/resource-graph?cluster=self&namespace=kube-system,kubeast')
  // the picker keeps its width: the first namespace and a count, every one in its title
  const picker = page.getByTestId('resource-graph-namespaces')
  await expect(picker).toHaveText(/kube-system \+1|kube-system 외 1개/, { timeout: 15000 })
  await expect(picker).toHaveAttribute('title', 'kube-system, kubeast')
  await expect(page.locator(NODES).first()).toBeVisible({ timeout: 30000 })
}

test.describe('resource graph', () => {
  test('renders nodes with the minimap and controls', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await openGraph(page)

    expect(await page.locator(NODES).count()).toBeGreaterThan(0)
    await expect(page.locator('.react-flow__minimap')).toBeVisible()
    await expect(page.locator('.react-flow__controls')).toBeVisible()
    expect(errors).toEqual([])
  })

  // The zoom buttons sat under the legend in the bottom-left corner, Fit view and Toggle interactivity
  // also with the legend folded: each must be the top element at its centre, the legend open or folded.
  test('the zoom buttons are clear of the legend, open or folded, and Fit View takes a click', async ({ page }) => {
    await openGraph(page)
    const controls = page.locator('.react-flow__controls')
    const legendToggle = page.getByRole('button', { name: /^(Legend|범례)/ })
    const legend = legendToggle.locator('..')
    const fitView = controls.getByRole('button', { name: 'Fit view', exact: true })
    for (const size of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(size)
      for (const open of ['true', 'false']) {
        if ((await legendToggle.getAttribute('aria-expanded')) !== open) await legendToggle.click()
        await expect(legendToggle).toHaveAttribute('aria-expanded', open)
        const where = `${size.width}×${size.height}, legend ${open === 'true' ? 'open' : 'folded'}`
        const [c, l] = [await box(controls), await box(legend)]
        expect(overlap(c, l), `${where}: controls ${JSON.stringify(c)}, legend ${JSON.stringify(l)}`).toBe(0)
        for (const name of ['Zoom in', 'Zoom out', 'Fit view', 'Toggle interactivity']) {
          const onTop = await controls.getByRole('button', { name, exact: true }).evaluate((el) => {
            const r = el.getBoundingClientRect()
            const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
            return !!top && el.contains(top)
          })
          expect(onTop, `${where}: ${name} is the top element at its centre`).toBe(true)
        }
        await fitView.click({ trial: true, timeout: 20_000 })
      }
    }
    // the click reaches Fit view: zoomed in, the graph moves back
    const transform = () => page.locator('.react-flow__viewport').evaluate((el) => (el as HTMLElement).style.transform)
    const before = await transform()
    await controls.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await expect.poll(transform, { timeout: 20_000 }).not.toBe(before)
    const zoomed = await transform()
    await fitView.click()
    await expect.poll(transform, { timeout: 20_000 }).not.toBe(zoomed)
  })

  test('grouping by namespace keeps every resource inside a group container', async ({ page }) => {
    await openGraph(page)

    await page.getByTestId('graph-group-by').click()
    await page.getByRole('option', { name: 'Namespace', exact: true }).click()
    const groups = page.locator(`${NODES}[data-id^="group-"]`)
    await expect(groups.first()).toBeVisible({ timeout: 30000 })

    const groupBoxes = await Promise.all((await groups.all()).map(box))
    const members = await page.locator(`${NODES}:not([data-id^="group-"])`).all()
    expect(members.length).toBeGreaterThan(0)
    for (const m of members) {
      const b = await box(m)
      const cx = b.x + b.width / 2
      const cy = b.y + b.height / 2
      const inside = groupBoxes.some((g) => cx >= g.x && cx <= g.x + g.width && cy >= g.y && cy <= g.y + g.height)
      expect(inside, `${await m.getAttribute('data-id')} sits inside a group`).toBe(true)
    }
  })

  test('clicking a resource opens its detail drawer', async ({ page }) => {
    await openGraph(page)
    // a node's id is Kind/namespace/name; its own text may be cut short
    const node = page.locator(`${NODES}[data-id^="Deployment/"]`).first()
    await expect(node).toBeVisible({ timeout: 30000 })
    const name = (await node.getAttribute('data-id'))!.split('/')[2]
    expect(name).toBeTruthy()
    await expect(node).toContainText(name)

    await node.click()
    const drawer = page.locator(DRAWER).last()
    await expect(drawer).toBeVisible({ timeout: 15000 })
    await expect(drawer.getByText(name!, { exact: true }).first()).toBeVisible()
  })

  // EndpointSlice → Service (and the other edges whose source kind sits on a lower row) used to loop back up
  // across the graph, and the Service sat a row above its Deployment.
  test('a Service shares its Deployment row, its EndpointSlice sits below it, and every edge runs down', async ({ page }) => {
    await page.goto('/cluster/resource-graph?cluster=self&namespace=kube-system')
    const service = page.locator(`${NODES}[data-id="Service/kube-system/kube-dns"]`)
    const deployment = page.locator(`${NODES}[data-id="Deployment/kube-system/coredns"]`)
    const slice = page.locator(`${NODES}[data-id^="EndpointSlice/kube-system/kube-dns-"]`).first()
    await expect(service).toBeVisible({ timeout: 30000 })
    const [s, d, e] = [await box(service), await box(deployment), await box(slice)]
    expect(Math.abs(s.y - d.y)).toBeLessThan(2)
    expect(e.y).toBeGreaterThan(s.y + s.height)

    // React Flow draws an edge from its source handle (a node's bottom) to its target handle (a node's top).
    const paths = await page.locator('.react-flow__edge-path').evaluateAll((els) => els.map((el) => el.getAttribute('d') ?? ''))
    expect(paths.length).toBeGreaterThan(0)
    const upward = paths.filter((d) => {
      const nums = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number)
      return nums.length >= 4 && nums[1] > nums[nums.length - 1]
    })
    expect(upward).toEqual([])
  })
})

test.describe('resource graph for a Read user', () => {
  test('leaves out what Kubernetes refuses, also right after an admin', async ({ request }) => {
    const kubectl = kubectlFor('kubeast')
    const admin = await login(request, EMAIL, PASSWORD)
    const email = `e2e-graph-read-${Date.now().toString(36)}@kubeast.local`
    let userId = ''
    try {
      userId = await createReader(request, admin, email)
      const reader = await login(request, email, READER_PW)
      const graph = async (token: string): Promise<Graph> => {
        const res = await request.get(`/api/v1/resource-graph?namespaces=${NS}&cluster=self`, { headers: bearer(token) })
        expect(res.status()).toBe(200)
        return res.json()
      }

      // The admin lists every Secret; that answer is now cached for 30 s.
      const asAdmin = await graph(admin)
      const listed = kubectl(`-n ${NS} get secrets -o jsonpath='{.items[*].metadata.name}'`).split(/\s+/).filter(Boolean)
      expect(secretNames(asAdmin)).toEqual(expect.arrayContaining(listed))

      // The reader may not list Secrets: the graph says so and keeps only the names its Pod specs carry.
      const asReader = await graph(reader)
      expect(asReader.forbidden_kinds).toContain('Secret')
      const pods = JSON.parse(kubectl(`-n ${NS} get pods -o json`)) as { items: { spec: any }[] }
      const referenced = new Set<string>()
      for (const { spec } of pods.items) {
        for (const v of spec.volumes ?? []) if (v.secret) referenced.add(v.secret.secretName)
        for (const c of [...(spec.initContainers ?? []), ...spec.containers]) {
          for (const e of c.envFrom ?? []) if (e.secretRef) referenced.add(e.secretRef.name)
          for (const e of c.env ?? []) if (e.valueFrom?.secretKeyRef) referenced.add(e.valueFrom.secretKeyRef.name)
        }
      }
      expect(secretNames(asReader).filter((s) => !referenced.has(s))).toEqual([])
      expect(secretNames(asReader).length).toBeLessThan(secretNames(asAdmin).length)
    } finally {
      if (userId) await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: bearer(admin), failOnStatusCode: false })
    }
  })

  test('draws the graph and names the kinds left out', async ({ browser, request }) => {
    const admin = await login(request, EMAIL, PASSWORD)
    const email = `e2e-graph-read-ui-${Date.now().toString(36)}@kubeast.local`
    let userId = ''
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    try {
      userId = await createReader(request, admin, email)
      const reader = await login(request, email, READER_PW)
      // the page's own query (it asks for pod groups), so both read the same cached graph
      const res = await request.get(`/api/v1/resource-graph?namespaces=${NS}&cluster=self&group_pods=1`, { headers: bearer(reader) })
      const expected = ((await res.json()) as Graph).nodes.length

      const page = await ctx.newPage()
      await page.goto('/login')
      await page.locator('input[autocomplete="email"]').first().fill(email)
      await page.locator('input[type="password"]').first().fill(READER_PW)
      await page.locator('button[type="submit"]').first().click()
      await page.waitForFunction(() => !document.querySelector('input[autocomplete="email"]'), { timeout: 20000 })
      await page.goto(`/cluster/resource-graph?cluster=self&namespace=${NS}`)

      // a reader lists RoleBindings through kubeast:cluster-reader; Secrets stay refused
      await expect(page.getByTestId('resource-graph-forbidden')).toHaveText(/^Secret[:\s]|view Secrets? in this cluster/, { timeout: 30000 })
      // the header's whole is the graph's boxes (it shows "drawn of whole" while filters hide some)
      await expect(page.getByTestId('graph-node-count')).toHaveAttribute('data-total', String(expected))
      await expect(page.locator(NODES).first()).toBeVisible({ timeout: 30000 })
    } finally {
      await ctx.close()
      if (userId) await request.delete(`/api/v1/auth/admin/users/${userId}`, { headers: bearer(admin), failOnStatusCode: false })
    }
  })
})

// Accounts made by the tests above are deleted after each test as well: a test that times out has its request context
// ended before its own finally runs, so the delete there never reaches the server. A second delete answers 404.
const madeUsers: { id: string; headers: Record<string, string> }[] = []
function madeUser<T>(id: T, headers: Record<string, string>): T {
  madeUsers.push({ id: String(id), headers })
  return id
}
test.afterEach(async ({ request }) => {
  for (const { id, headers } of madeUsers.splice(0)) await request.delete(`/api/v1/auth/admin/users/${id}`, { headers, failOnStatusCode: false })
})
