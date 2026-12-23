import { test, expect, type Page } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, bearer, login, moduleOff, stamp } from './dashboards-crud-support'

// The alert rule draft's "no data" rule: pressing it adds a second rule, <alert>NoData, in the same group (absent() of the
// panel query), the hand-off to the AI Chat carries both and sends nothing, and for a query with a comparison the button
// cannot be pressed and says why. Nothing is applied to the cluster. It runs when the dashboards module is on for the
// cluster and the cluster has the PrometheusRule kind; it skips with the reason otherwise.

const docOf = (run: string, suffix: string, expr: string) => ({
  apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
  metadata: { name: `e2e-nodata-${run}${suffix}`, title: `E2E no data ${run}${suffix}`, scope: { cluster: CLUSTER } },
  spec: {
    time: { from: 'now-6h', to: 'now' },
    panels: { p: { kind: 'timeseries', title: 'Targets', queries: [{ refId: 'A', store: 'prometheus', expr, legend: 'up' }] } },
    layout: { items: [{ panel: 'p', x: 0, y: 0, w: 12, h: 6 }] },
  },
})

test.describe('alert rule draft: the no-data rule', () => {
  let admin = ''
  let skip = ''
  const made = new Made()
  const run = `nd${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    const crds = await request.get('/api/v1/cluster/crds', { params: { cluster: CLUSTER }, headers: bearer(admin) })
    const has = crds.ok() && ((await crds.json()) as Array<{ group?: string; kind?: string }>).some((c) => c.group === 'monitoring.coreos.com' && c.kind === 'PrometheusRule')
    if (!has) skip = `cluster ${CLUSTER} has no PrometheusRule kind`
  })
  test.afterAll(async ({ request }) => {
    await made.clean(request)
  })
  test.beforeEach(() => test.skip(!!skip, skip))

  const openDraft = async (page: Page, id: string) => {
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
    await page.getByTestId('panel-menu').first().click({ timeout: 20_000 })
    const item = page.getByTestId('panel-menu-rule-draft')
    await item.waitFor({ state: 'visible', timeout: 20_000 })
    await item.click()
    await page.getByTestId('rule-threshold').fill('1')
  }

  test('pressing it adds the NoData rule to the YAML and the hand-off to the chat, and sends nothing', async ({ page, request }) => {
    const seen: string[] = []
    page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/v1/ai/')) seen.push(`${r.method()} ${new URL(r.url()).pathname}`) })
    const env = await made.dashboard(request, admin, docOf(run, 'a', 'sum(up)'))
    await openDraft(page, env.dashboard.metadata.id)
    await expect(page.getByTestId('rule-yaml')).not.toContainText('NoData')
    await expect(page.getByTestId('rule-nodata')).toHaveAttribute('aria-pressed', 'false')
    await page.getByTestId('rule-nodata').click()
    await expect(page.getByTestId('rule-nodata')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('rule-yaml')).toContainText('NoData')
    await expect(page.getByTestId('rule-yaml')).toContainText('absent(sum(up))')
    await page.getByTestId('rule-to-chat').click()
    await expect(page).toHaveURL(/\/ai-chat/)
    await expect(page.getByTestId('chat-input')).toHaveValue(/absent\(sum\(up\)\)/)
    expect(seen.filter((s) => /\/(chat|floating-chat|approve)$/.test(s))).toEqual([])
  })

  test('a query with a comparison cannot have it, and the page says why', async ({ page, request }) => {
    const env = await made.dashboard(request, admin, docOf(run, 'b', 'up == 0'))
    await openDraft(page, env.dashboard.metadata.id)
    await expect(page.getByTestId('rule-nodata')).toBeDisabled()
    await expect(page.getByTestId('rule-nodata-why')).toBeVisible()
    await expect(page.getByTestId('rule-yaml')).not.toContainText('NoData')
  })
})
