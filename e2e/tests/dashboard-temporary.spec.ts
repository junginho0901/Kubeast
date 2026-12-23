import { test, expect } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, bearer, docOf, login, moduleOff, stamp } from './dashboards-crud-support'
import { kitOn } from './kit-flag'

// The dashboards module's temporary dashboards (docs/dashboards.md, "Temporary dashboards"): a new dashboard's settings
// offer an end only while the service has them on (/cluster/features names `dashboards-temporary`), a dashboard made with
// an end shows it in the list, and the preview of an AI draft opens the document of the person's own waiting approval,
// with nothing to edit and nothing stored.
//
// It runs when the dashboards module and its temporary switch are on for E2E_DASHBOARDS_CLUSTER (a skip says which is
// off). The dashboards it makes are deleted at the end; the preview test answers the approval read itself.

const APPROVAL = 'e2e-preview-approval'

test.describe('temporary dashboards', () => {
  let admin = ''
  let skip = ''
  const made = new Made()
  const run = `e2etmp${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    const res = await request.get(`/api/v1/cluster/features?cluster=${CLUSTER}`, { headers: bearer(admin) })
    const on = res.ok() ? ((await res.json()).modules?.enabled ?? []) : []
    if (!on.includes('dashboards-temporary')) skip = 'temporary dashboards must be on (modules.dashboards.temporary.enabled)'
    // the temporary-dashboards switch is told from outside the product: with E2E_TEMPORARY=1 an answer that has it off fails
    if (skip && skip.startsWith('temporary') && kitOn('E2E_TEMPORARY')) throw new Error(`E2E_TEMPORARY=1 but ${skip}`)
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    if (admin) await made.sweep(request, admin, run)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('a new dashboard offers an end, and one made with an end shows it in the list', async ({ page, request }) => {
    await page.goto(`/dashboards/new?cluster=${CLUSTER}`)
    await expect(page.getByTestId('settings-temporary')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('settings-temporary-hours')).toHaveCount(0)
    await page.getByTestId('settings-temporary-on').click()
    await expect(page.getByTestId('settings-temporary-hours')).toBeVisible()

    const res = await request.post('/api/v1/dashboards/', { headers: bearer(admin), data: { dashboard: docOf(`e2e-tmp-${run}`, `E2E temporary ${run}`), visibility: 'shared', message: 'e2e create', expires_in_hours: 1 } })
    expect(res.status(), await res.text()).toBe(201)
    const env = await res.json()
    made.track(env.dashboard.metadata.id, admin)
    expect(env.expires_at, 'the end is in the answer').toBeTruthy()

    await page.goto(`/dashboards?cluster=${CLUSTER}`)
    await page.getByPlaceholder(/search/i).fill(run)
    await expect(page.getByText(`E2E temporary ${run}`)).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboards-row-temporary').first()).toBeVisible()
  })

  test('the preview of a waiting draft shows the document with nothing to edit', async ({ page }) => {
    const doc = docOf(`e2e-draft-${run}`, `E2E draft ${run}`)
    await page.route((u) => u.pathname === `/api/v1/ai/tool-approvals/${APPROVAL}`, (route) =>
      route.fulfill({ json: { id: APPROVAL, tool: 'dashboards_create', status: 'pending', cluster: CLUSTER, created_at: new Date().toISOString(), args: { dashboard: doc, visibility: 'private' } } }))
    await page.goto(`/dashboards/preview/${APPROVAL}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-preview-banner')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(`E2E draft ${run}`).first()).toBeVisible()
    await expect(page.getByTestId('dashboard-edit')).toHaveCount(0)
    await expect(page.getByTestId('dashboard-history-link')).toHaveCount(0)
  })
})
