import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { sessionToken } from './session-token'
import { runKind } from './kind-names'

// Two clusters side by side: "All clusters" in the Alerts inbox, the clusters it was not let read, and the Fleet line
// of the menu. Needs two registered clusters that answer (the same cluster registered twice will do); the alerts are
// severity info, which the investigator filters out, so no model runs.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })
const INBOX = /\/api\/v1\/alerts\/inbox\?/
const CLUSTERS = /\/api\/v1\/clusters\?accessibleOnly=true/

type Cluster = { id: string; display_name?: string }

function webhookToken(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-multicluster-'))
  const kc = path.join(dir, 'kubeconfig')
  fs.writeFileSync(kc, execSync(`kind get kubeconfig --name ${runKind('kubeast')}`, { encoding: 'utf8' }), { mode: 0o600 })
  const out = execSync(`kubectl --kubeconfig ${kc} -n kubeast get secret kubeast-secrets -o jsonpath={.data.ALERT_WEBHOOK_TOKEN}`, { encoding: 'utf8' })
  return Buffer.from(out.trim(), 'base64').toString()
}

// the table scrolls in its own box, inside the screen: nothing around that box grows wider with it
async function expectFits(page: Page, table: string) {
  const found = await page.getByTestId(table).evaluate((el) => {
    const box = el.parentElement!
    const wider: string[] = []
    for (let n = box.parentElement; n; n = n.parentElement) {
      if (n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 1) wider.push(`${n.tagName}.${n.className}`)
    }
    return { right: box.getBoundingClientRect().right, window: window.innerWidth, overflow: getComputedStyle(box).overflowX, wider }
  })
  expect(found.right).toBeLessThanOrEqual(found.window)
  expect(found.overflow).toBe('auto')
  expect(found.wider).toEqual([])
}

test.describe('More than one cluster', () => {
  test.describe.configure({ mode: 'serial' })
  const id = Date.now().toString(36)
  const name = `E2EMulti${id}`
  const startsAt = new Date().toISOString()
  let clusters: Cluster[] = []
  let token = ''
  let inboxOn = false
  const rowIds: Record<string, string> = {}
  const label = (c: Cluster) => c.display_name || c.id

  const post = (request: APIRequestContext, cluster: string, status: 'firing' | 'resolved') =>
    request.post(`/api/v1/alerts/webhook?cluster=${cluster}`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        version: '4', groupKey: `{}:{alertname="${name}"}`, status, receiver: 'kubeast', externalURL: 'http://alertmanager.e2e:9093',
        alerts: [{
          status, startsAt, ...(status === 'resolved' ? { endsAt: new Date().toISOString() } : {}), fingerprint: `multi-${id}`,
          labels: { alertname: name, severity: 'info', namespace: 'default' }, annotations: { summary: `on ${cluster}` }, generatorURL: 'http://prometheus.e2e/graph',
        }],
      },
    })

  test.beforeAll(async ({ request }) => {
    const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
    expect(res.ok(), `login: ${res.status()}`).toBeTruthy()
    const admin = sessionToken(res)
    const listed = await (await request.get('/api/v1/clusters?accessibleOnly=true', { headers: bearer(admin) })).json()
    clusters = (listed.items as Cluster[]).slice(0, 2)
    const features = await (await request.get('/api/v1/cluster/features', { headers: bearer(admin) })).json()
    inboxOn = !!features.alertInvestigation?.enabled
    if (clusters.length < 2 || !inboxOn) return
    token = webhookToken()
    for (const c of clusters) {
      expect((await post(request, c.id, 'firing')).status()).toBe(200)
      const mine = await request.get('/api/v1/alerts/inbox', { headers: bearer(admin), params: { cluster: c.id, q: id } })
      rowIds[c.id] = (await mine.json()).items[0].id
    }
  })

  test.afterAll(async ({ request }) => {
    if (!token) return
    for (const c of clusters) await post(request, c.id, 'resolved')
  })

  test.beforeEach(() => {
    test.skip(clusters.length < 2, 'one registered cluster: "All clusters" and the Fleet line need two (a second registration of the same cluster will do)')
  })

  const openAll = async (page: Page) => {
    await page.goto(`/alerts?cluster=${clusters[0].id}`)
    await page.getByTestId('alert-inbox-search').fill(id)
    await expect(page.getByTestId(`alert-row-${rowIds[clusters[0].id]}`)).toBeVisible()
    await expect(page.getByTestId(`alert-row-${rowIds[clusters[1].id]}`)).toHaveCount(0)
    await page.getByTestId('alert-scope-all').click()
  }

  test('All clusters lists the alerts of both, each row naming its cluster', async ({ page }) => {
    test.skip(!inboxOn, 'alert investigation (the webhook) is off')
    await openAll(page)
    for (const c of clusters) {
      await expect(page.getByTestId(`alert-row-${rowIds[c.id]}`).getByTestId('alert-row-cluster')).toHaveText(label(c))
    }
    await expect(page.getByTestId('alert-scope-not-read')).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 844 })
    await expectFits(page, 'alert-inbox-table')
  })

  test('a cluster that was not read is named as not shown', async ({ page }) => {
    test.skip(!inboxOn, 'alert investigation (the webhook) is off')
    const [, other] = clusters
    // what the server answers for a cluster the person does not read as a whole: no rows and no count for it
    await page.route(INBOX, async (route) => {
      if (!new URL(route.request().url()).searchParams.has('clusters')) return route.continue()
      const response = await route.fetch()
      const body = await response.json()
      delete body.counts_by_cluster[other.id]
      body.items = body.items.filter((i: { cluster: string }) => i.cluster !== other.id)
      await route.fulfill({ response, json: body })
    })
    await openAll(page)
    await expect(page.getByTestId('alert-scope-not-read')).toContainText(label(other))
    await expect(page.getByTestId('alert-scope-not-read')).not.toContainText(label(clusters[0]))
    await expect(page.getByTestId(`alert-row-${rowIds[clusters[0].id]}`)).toBeVisible()
    await expect(page.getByTestId(`alert-row-${rowIds[other.id]}`)).toHaveCount(0)
  })

  test('the Fleet line of the menu opens one line for each cluster', async ({ page }) => {
    await page.goto(`/?cluster=${clusters[0].id}`)
    await page.getByTestId('nav-fleet').click()
    await expect(page).toHaveURL(/\/fleet/)
    for (const c of clusters) {
      const row = page.getByTestId(`fleet-row-${c.id}`)
      await expect(row).toContainText(label(c))
      await expect(row.getByTestId('fleet-nodes')).toHaveText(/^≈?[\d,]+$/, { timeout: 20000 })
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await expectFits(page, 'fleet-table')

    // a name leads to that cluster's overview and becomes the choice, as picked in the sidebar
    const [, other] = clusters
    await page.getByTestId(`fleet-row-${other.id}`).getByTestId('fleet-cluster').click()
    await expect(page).toHaveURL((url) => url.pathname === '/' && url.searchParams.get('cluster') === other.id)
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem('kubeast:current-cluster'))).toBe(other.id)
  })

  test('with one cluster the menu has no Fleet line', async ({ page }) => {
    test.skip(!inboxOn, 'alert investigation is off: no Alerts line to tell that the menu is drawn')
    await page.route(CLUSTERS, async (route) => {
      const response = await route.fetch()
      const body = await response.json()
      await route.fulfill({ response, json: { ...body, items: body.items.filter((c: Cluster) => c.id === clusters[0].id) } })
    })
    const read = page.waitForResponse(CLUSTERS)
    await page.goto(`/?cluster=${clusters[0].id}`)
    await read
    // a line beside it, so the menu is drawn
    await expect(page.getByTestId('nav-alerts')).toBeVisible()
    await expect(page.getByTestId('nav-fleet')).toHaveCount(0)
  })
})
