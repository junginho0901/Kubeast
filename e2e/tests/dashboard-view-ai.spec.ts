import { test, expect, type Page } from '@playwright/test'
import {
  ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, dropPerson, login, makePerson, moduleOff, openAs, readDoc, stamp, type Person,
} from './dashboards-crud-support'

// The AI help on a dashboard's view: "Explain this panel" in a panel's menu (one request when the person opens it, a
// window with the explanation and what the server read, nothing changed) and "Fix with AI" on a panel whose read failed
// (it opens the panel's editor, whose help makes one fix request and puts the proposal in the draft; nothing is saved).
// Where the AI is off, or the person may not change the dashboard (for the fix), the items are not drawn and no request
// goes to the AI.
//
// The AI switch is stood in on the features answer, the model's answer on POST /api/v1/ai/screen-assist and the failed
// read on the Prometheus range route, so the spec needs no model and no Prometheus. The dashboard and the Read account
// it makes are deleted at the end.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER; it skips with the reason otherwise.

const FEATURES = /\/api\/v1\/cluster\/features(\?|$)/
const SCREEN_ASSIST = /\/api\/v1\/ai\/screen-assist(\?|$)/
const RANGE = /\/prometheus\/query_range/
const QUERY = 'sum(rate(up[5m]))'
const BAD_READ = '1:5: parse error: unexpected end of input'

async function aiSwitch(page: Page, on: boolean): Promise<void> {
  await page.route(FEATURES, async (route) => {
    const res = await route.fetch()
    const f = await res.json()
    await route.fulfill({ response: res, json: { ...f, ai: { ...(f.ai ?? {}), enabled: on } } })
  })
}

const failRead = (page: Page) => page.route(RANGE, (route) => route.fulfill({ status: 400, json: { detail: BAD_READ } }))

test.describe('dashboard view: the AI help on a panel', () => {
  let admin = ''
  let skip = ''
  let id = ''
  let reader: Person | undefined
  const made = new Made()
  const run = `e2edash${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    const doc = {
      apiVersion: 'kubeast.io/dashboards/v1alpha1',
      kind: 'Dashboard',
      metadata: { name: `e2e-viewai-${run}`, title: `E2E view AI ${run}`, scope: { cluster: CLUSTER } },
      spec: {
        time: { from: 'now-1h', to: 'now' },
        panels: { rate: { kind: 'timeseries', title: 'Rate', queries: [{ refId: 'A', store: 'prometheus', expr: QUERY }] } },
        layout: { items: [{ panel: 'rate', x: 0, y: 0, w: 12, h: 8 }] },
      },
    }
    id = (await made.dashboard(request, admin, doc, 'shared')).dashboard.metadata.id
    reader = await makePerson(request, admin, 'viewai-read', 'Read')
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
    await dropPerson(request, admin, reader)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const open = (page: Page) => page.goto(`/dashboards/${id}?cluster=${CLUSTER}`)
  const menu = async (page: Page) => {
    await page.getByTestId('panel-menu').first().click({ timeout: 20_000 })
    await expect(page.getByTestId('panel-menu-list')).toBeVisible()
  }

  test('"Explain this panel": nothing is asked until it is pressed, then one request with the panel\'s query, and the window shows the answer', async ({ page }) => {
    await aiSwitch(page, true)
    const bodies: any[] = []
    const headers: string[] = []
    await page.route(SCREEN_ASSIST, (route) => {
      bodies.push(route.request().postDataJSON())
      headers.push(route.request().headers()['x-cluster-name'] ?? '')
      return route.fulfill({ json: { say: 'The panel shows the rate of scrapes that are up.', actions: [], ask: [], dropped: [], tries: 0, summary: { reads: 1, queries: [] } } })
    })
    await open(page)
    await expect(page.getByTestId('dashboard-view')).toBeVisible({ timeout: 20_000 })
    await menu(page)
    expect(bodies, 'opening the page and the menu asks nothing').toHaveLength(0)
    await page.getByTestId('panel-menu-explain').click()
    await expect(page.getByTestId('view-explain')).toBeVisible()
    await expect(page.getByTestId('view-explain-text')).toContainText('rate of scrapes', { timeout: 30_000 })
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ task: 'explain_panel', dashboard_id: id, actions: [] })
    expect(bodies[0].panel.queries[0]).toMatchObject({ ref_id: 'A', store: 'prometheus', expr: QUERY })
    expect(headers[0]).toBe(CLUSTER)
  })

  test('an explanation that fails says the AI did not answer, with its reason, and the dashboard is not changed', async ({ page, request }) => {
    await aiSwitch(page, true)
    await page.route(SCREEN_ASSIST, (route) => route.fulfill({ status: 502, json: { detail: 'model unreachable' } }))
    await open(page)
    await menu(page)
    await page.getByTestId('panel-menu-explain').click()
    await expect(page.getByTestId('view-explain-failure')).toContainText('model unreachable', { timeout: 30_000 })
    await expect(page.getByTestId('view-explain-text')).toHaveCount(0)
    expect((await readDoc(request, admin, id)).dashboard.metadata.version).toBe(1)
  })

  test('"Fix with AI" on a failed panel opens the editor, makes one fix request with the failure, shows the proposal and saves nothing', async ({ page, request }) => {
    await aiSwitch(page, true)
    await failRead(page)
    const bodies: any[] = []
    await page.route(SCREEN_ASSIST, (route) => {
      bodies.push(route.request().postDataJSON())
      return route.fulfill({ json: { say: 'The query was cut short; it now closes the bracket.', actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'sum(up)' } }], ask: [], dropped: [], tries: 1 } })
    })
    await open(page)
    await expect(page.getByTestId('panel-error')).toBeVisible({ timeout: 30_000 })
    expect(bodies).toHaveLength(0)
    await page.getByTestId('panel-fix-ai').click()
    await expect(page.getByTestId('panel-editor')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('ai-say')).toContainText('closes the bracket', { timeout: 30_000 })
    await expect(page.getByTestId('ai-undo')).toBeVisible()
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ task: 'fix_query', dashboard_id: id })
    expect(bodies[0].panel.error).toContain('parse error')
    // the proposal is in the editor's draft only: the stored dashboard is as it was
    const stored = await readDoc(request, admin, id)
    expect(stored.dashboard.metadata.version).toBe(1)
    expect(stored.dashboard.spec.panels.rate.queries[0].expr).toBe(QUERY)
  })

  test('with the AI off neither the menu item nor the fix button is drawn and no request goes to the AI', async ({ page }) => {
    await aiSwitch(page, false)
    await failRead(page)
    const asked: string[] = []
    page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/v1/ai/')) asked.push(r.url()) })
    await open(page)
    await expect(page.getByTestId('panel-error')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('panel-fix-ai')).toHaveCount(0)
    await menu(page)
    await expect(page.getByTestId('panel-menu-explain')).toHaveCount(0)
    expect(asked).toEqual([])
  })

  test('a person who may only read has no "Fix with AI" on a failed panel and nothing is asked of the AI', async ({ browser }) => {
    const { context, page } = await openAs(browser, reader as Person)
    try {
      await aiSwitch(page, true)
      await failRead(page)
      const asked: string[] = []
      page.on('request', (r) => { if (SCREEN_ASSIST.test(new URL(r.url()).pathname)) asked.push(r.url()) })
      await open(page)
      await expect(page.getByTestId('panel-error')).toBeVisible({ timeout: 30_000 })
      await expect(page.getByTestId('panel-fix-ai')).toHaveCount(0)
      expect(asked).toEqual([])
    } finally {
      await context.close()
    }
  })
})
