import { test, expect } from '@playwright/test'
import { kitOn } from './kit-flag'
import { CLUSTER, bearer, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp } from './dashboards-ui-support'

// The Alerts screen's Rules tab and the dashboard's "Copy link with this time range". It runs when the dashboards module
// is on for E2E_DASHBOARDS_CLUSTER (else E2E_CLICKPATH_CLUSTER, else "default"); it skips with the reason otherwise.
// The rules answer is stood in, so no Prometheus is needed.

const RULES = /\/api\/v1\/cluster\/prometheus\/rules(\?|$)/

test.describe('alerts rules tab and dashboard link', () => {
  let admin = ''
  let skip = ''
  let id = ''
  // alerting.mode b: the Rules tab is the editing screen, which alert-rules-edit.spec.ts tries
  let editing = false
  const EDITING = 'with alerting.mode b the Rules tab is the editing screen'
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    // With neither AI alert investigation nor the alert store on the cluster the Alerts screen opens on the Rules tab by itself (utils/alertsTabs.ts); these tests press it.
    // That is read from the features, not from the page: a page that does not draw the tab then fails the test.
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })).json()
    editing = features.alerting?.mode === 'b'
    const investigations = features.ai?.enabled !== false && features.alertInvestigation?.enabled === true
    const store = features.alertStore?.enabled === true && (features.alertStore.clusters ?? []).includes(CLUSTER)
    // deploy/kind/values.yaml turns both on for every kind run; the run script says so with E2E_ALERTS=1, and then an answer that has them off fails
    if (!investigations && !store) {
      skip = `the Alerts screen of ${CLUSTER} opens on the Rules tab by itself (no alert investigations and no alert store on it)`
      if (kitOn('E2E_ALERTS')) throw new Error(`E2E_ALERTS=1 but ${skip}`)
      return
    }
    const spec = {
      time: { from: 'now-1h', to: 'now' },
      panels: { ts: { kind: 'timeseries', title: 'Up', queries: [prom('A', 'up')] } },
      layout: { items: [{ panel: 'ts', x: 0, y: 0, w: 24, h: 8 }] },
    }
    id = (await createDashboard(request, admin, dashboardOf(`e2e-nav-b-${tag}`, `E2E nav b ${tag}`, spec), 'e2e nav b')).id
  })

  test.afterAll(async ({ request }) => {
    if (admin && id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip || !id, skip || 'the dashboard was not made')
  })

  test('the Rules tab reads nothing until it is pressed, then lists the rules, failing ones first', async ({ page }) => {
    test.skip(editing, EDITING)
    let reads = 0
    await page.route(RULES, async (route) => {
      reads += 1
      await route.fulfill({
        json: {
          available: true,
          shared: false,
          rules: [
            { group: 'g', name: 'Quiet', type: 'alerting', query: 'up == 0', state: 'inactive', health: 'ok' },
            { group: 'g', name: 'Broken', type: 'alerting', query: 'bad(', state: 'inactive', health: 'err', last_error: 'parse error' },
          ],
        },
      })
    })
    await page.goto(`/alerts?cluster=${CLUSTER}`)
    const tab = page.getByTestId('alert-tab-rules')
    await expect(tab).toBeVisible({ timeout: 20_000 })
    expect(reads).toBe(0)
    await tab.click()
    await expect(page.getByTestId('alert-rules-table')).toBeVisible()
    const rows = page.getByTestId('alert-rules-row')
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText('Broken')
    await expect(page.getByTestId('alert-rules-error')).toContainText('parse error')
    expect(reads).toBe(1)
    await page.getByTestId('alert-rules-filter').fill('quiet')
    await expect(rows).toHaveCount(1)
    // a status tab brings the alert list back and leaves the Rules panel
    await page.getByTestId('alert-tab-all').click()
    await expect(page.getByTestId('alert-inbox-table')).toBeVisible()
    await expect(page.getByTestId('alert-rules')).toHaveCount(0)
  })

  test('each rule row links to the coverage map filtered by its name, and fixing opens AI Chat with the draft without sending', async ({ page }) => {
    test.skip(editing, EDITING)
    // a send is the POST that makes the conversation and the chat stream; the reads AI Chat makes on opening (/ai/config) are not one
    let sends = 0
    page.on('request', (req) => {
      if (req.method() === 'POST' && /\/api\/v1\/(sessions(\?|$)|ai\/sessions\/[^/]+\/chat)/.test(req.url())) sends += 1
    })
    await page.route(RULES, (route) => route.fulfill({
      json: {
        available: true,
        rules: [
          { group: 'g', name: 'Quiet', type: 'alerting', query: 'up == 0', state: 'inactive', health: 'ok' },
          { group: 'g', name: 'Broken', type: 'alerting', query: 'bad(', state: 'inactive', health: 'err', last_error: 'parse error' },
          { group: 'g', name: 'Broken', type: 'alerting', query: 'bad2(', state: 'inactive', health: 'ok' },
        ],
      },
    }))
    await page.goto(`/alerts?cluster=${CLUSTER}`)
    const tab = page.getByTestId('alert-tab-rules')
    await expect(tab).toBeVisible({ timeout: 20_000 })
    await tab.click()
    await expect(page.getByTestId('alert-rules-row')).toHaveCount(3)
    await expect(page.getByTestId('alert-rules-coverage').first()).toHaveAttribute('href', /\/coverage\?rule=Broken$/)
    await page.getByTestId('alert-rules-coverage').first().click()
    await expect(page).toHaveURL(/\/coverage\?.*rule=Broken/)
    // Fix leaves the screen for AI Chat, so it comes after the coverage check, from the Alerts screen again
    await page.goto(`/alerts?cluster=${CLUSTER}`)
    await expect(tab).toBeVisible({ timeout: 20_000 })
    await tab.click()
    const fix = page.getByTestId('alert-rules-fix')
    await expect(fix).toHaveCount(1)
    await fix.click()
    await expect(page).toHaveURL(/\/ai-chat/)
    await expect(page.getByTestId('chat-input')).toHaveValue(/bad\([\s\S]*parse error/)
    expect(sends).toBe(0)
  })

  test('a cluster with no Prometheus gets one grey line', async ({ page }) => {
    test.skip(editing, EDITING)
    await page.route(RULES, (route) => route.fulfill({ json: { available: false } }))
    await page.goto(`/alerts?cluster=${CLUSTER}`)
    const tab = page.getByTestId('alert-tab-rules')
    await expect(tab).toBeVisible({ timeout: 20_000 })
    await tab.click()
    await expect(page.getByTestId('alert-rules-none')).toContainText(/no Prometheus|Prometheus가 없습니다/)
    await expect(page.getByTestId('alert-rules-row')).toHaveCount(0)
  })

  test('Copy link with this time range puts the range as two times in the clipboard, without viewPanel', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined)
    // a real viewPanel opens a window-wide modal (1c92a835d) that covers the header menu, and closing it takes viewPanel out of the address.
    // A name no panel has leaves the address holding viewPanel and draws no modal (DashboardViewPage.tsx: the modal needs the panel), so the menu is
    // reachable while the address still carries it: the link must be made without it.
    await page.goto(`/dashboards/${id}?cluster=${CLUSTER}&viewPanel=no-such-panel`)
    await expect(page.getByTestId('dashboard-more')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboard-panel-large')).toHaveCount(0)
    expect(new URL(page.url()).searchParams.get('viewPanel'), 'the address holds viewPanel when the link is copied').toBe('no-such-panel')
    await page.getByTestId('dashboard-more').click()
    await page.getByTestId('dashboard-copy-link').click()
    await expect(page.getByTestId('dashboard-link-copied')).toHaveText(/\S/)
    const link = new URL(await page.evaluate(() => navigator.clipboard.readText()))
    expect(link.pathname).toBe(`/dashboards/${id}`)
    expect(link.searchParams.get('viewPanel')).toBeNull()
    expect(link.searchParams.get('from')).toMatch(/^\d+$/)
    expect(link.searchParams.get('to')).toMatch(/^\d+$/)
  })
})
