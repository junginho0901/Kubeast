import { test, expect, type APIRequestContext } from '@playwright/test'
import { CLUSTER, bearer, createDashboard, dashboardOf, login, moduleOff, prom, removeDashboard, stamp, watchRangeReads } from './dashboards-ui-support'

// The dashboards module's variables on the view: a picker for a custom variable (one value, several with All), a field
// for a textbox and a picker filled from the store for a query variable. A choice goes into the address (var-<name>),
// the panel's title and text and the query the panel sends to the query pool (/prometheus/query_range), so the checks
// read the request the page makes and not a drawn number: they need no series in the store.
//
// It runs when the dashboards module is on for E2E_DASHBOARDS_CLUSTER, else E2E_CLICKPATH_CLUSTER, else "default"; it skips with the reason
// otherwise. The query variable's test also needs the cluster's Prometheus to answer label_values(up, job).

test.describe('dashboard variables', () => {
  test.describe.configure({ timeout: 90_000 })
  let admin = ''
  let skip = ''
  let id = ''
  let jobs: string[] = []
  const tag = stamp()

  const spec = {
    time: { from: 'now-1h', to: 'now' },
    variables: [
      { name: 'svc', label: 'Service', kind: 'custom', options: [{ text: 'alpha', value: 'alpha' }, { text: 'beta', value: 'beta' }], current: { text: 'alpha', value: 'alpha' } },
      { name: 'env', label: 'Env', kind: 'custom', multi: true, includeAll: true, options: [{ text: 'dev', value: 'dev' }, { text: 'prod', value: 'prod' }], current: { text: 'All', value: '$__all' } },
      { name: 'who', label: 'Who', kind: 'textbox', ext: { query: 'one' } },
      { name: 'job', label: 'Job', kind: 'query', store: 'prometheus', query: { fn: 'label_values', expr: 'up', label: 'job' } },
    ],
    panels: {
      rq: { kind: 'timeseries', title: 'Requests of $svc', queries: [prom('A', 'up{service="$svc", env=~"$env"}')] },
      jb: { kind: 'timeseries', title: 'Jobs', queries: [prom('A', 'up{job="$job"}')] },
      note: { kind: 'text', title: 'Note', options: { mode: 'markdown', content: 'who is $who' } },
    },
    layout: { items: [{ panel: 'rq', x: 0, y: 0, w: 12, h: 8 }, { panel: 'jb', x: 12, y: 0, w: 12, h: 8 }, { panel: 'note', x: 0, y: 8, w: 24, h: 3 }] },
  }

  async function jobValues(request: APIRequestContext): Promise<string[]> {
    const res = await request.get(`/api/v1/obs/prometheus/labels?${new URLSearchParams({ cluster: CLUSTER, label: 'job', selector: 'up' })}`, { headers: bearer(admin), failOnStatusCode: false })
    return res.ok() ? ((await res.json()).values ?? []) : []
  }

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    jobs = await jobValues(request)
    id = (await createDashboard(request, admin, dashboardOf(`e2e-vars-${tag}`, `E2E variables ${tag}`, spec), 'e2e variables')).id
  })

  test.afterAll(async ({ request }) => {
    if (admin && id) await removeDashboard(request, admin, id)
  })

  test.beforeEach(() => {
    test.skip(!!skip || !id, skip || 'the dashboard was not made')
  })

  const view = (page: import('@playwright/test').Page, extra = '') => page.goto(`/dashboards/${id}?cluster=${CLUSTER}${extra}`)
  const hasRead = (reads: ReturnType<typeof watchRangeReads>, text: string) => () => reads.some((r) => r.query.includes(text))

  test('the saved current is chosen at load: the picker, the panel title and the query sent say alpha', async ({ page }) => {
    const reads = watchRangeReads(page)
    await view(page)
    const picker = page.getByTestId('dashboard-variable-svc')
    await expect(picker).toHaveAttribute('aria-label', 'Service: alpha', { timeout: 20_000 })
    await expect(page.getByRole('heading', { name: 'Requests of alpha' })).toBeVisible()
    await expect.poll(hasRead(reads, 'service="alpha"'), { timeout: 30_000 }).toBe(true)
    expect(reads.some((r) => r.query.includes('$svc')), 'no query went out with the variable unwritten').toBe(false)
  })

  test("choosing another value puts it in the address and the title, and the next query carries it", async ({ page }) => {
    const reads = watchRangeReads(page)
    await view(page)
    await expect(page.getByTestId('dashboard-variable-svc')).toHaveAttribute('aria-label', 'Service: alpha', { timeout: 20_000 })
    await page.getByTestId('dashboard-variable-svc').click()
    await page.getByRole('option', { name: 'beta', exact: true }).click()
    await expect(page).toHaveURL(/[?&]var-svc=beta(&|$)/)
    await expect(page.getByTestId('dashboard-variable-svc')).toHaveAttribute('aria-label', 'Service: beta')
    await expect(page.getByRole('heading', { name: 'Requests of beta' })).toBeVisible({ timeout: 20_000 })
    await expect.poll(hasRead(reads, 'service="beta"'), { timeout: 30_000 }).toBe(true)
  })

  test('a value in the address is taken at load, and no query goes out with the saved one', async ({ page }) => {
    const reads = watchRangeReads(page)
    await view(page, '&var-svc=beta')
    await expect(page.getByTestId('dashboard-variable-svc')).toHaveAttribute('aria-label', 'Service: beta', { timeout: 20_000 })
    await expect.poll(hasRead(reads, 'service="beta"'), { timeout: 30_000 }).toBe(true)
    expect(reads.some((r) => r.query.includes('service="alpha"')), 'the saved value was not read first').toBe(false)
  })

  test('a several-value variable: All is every option, one pick drops All, two picks are joined for a regex matcher', async ({ page }) => {
    const reads = watchRangeReads(page)
    await view(page)
    const picker = page.getByTestId('dashboard-variable-env')
    await expect(picker).toHaveAttribute('aria-label', 'Env: All', { timeout: 20_000 })
    await expect.poll(hasRead(reads, 'env=~'), { timeout: 30_000 }).toBe(true)
    await picker.click()
    await page.getByRole('button', { name: 'dev', exact: true }).click()
    // a several-value pick is held while the list is open and handed on once, when it closes
    await expect(picker).toHaveAttribute('aria-label', 'Env: dev')
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/[?&]var-env=dev(&|$)/)
    await expect.poll(hasRead(reads, 'env=~"dev"'), { timeout: 30_000 }).toBe(true)
    await picker.click()
    await page.getByRole('button', { name: 'prod', exact: true }).click()
    await expect(picker).toHaveAttribute('aria-label', 'Env: dev + prod')
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/[?&]var-env=dev&var-env=prod(&|$)/)
    await expect.poll(() => reads.some((r) => /env=~"\(dev\|prod\)"/.test(r.query)), { timeout: 30_000 }).toBe(true)
  })

  test('a textbox takes its value on Enter: the address and the text panel follow', async ({ page }) => {
    await view(page)
    const box = page.getByTestId('dashboard-variable-who')
    await expect(box).toHaveValue('one', { timeout: 20_000 })
    await expect(page.getByTestId('text-panel')).toContainText('who is one')
    await box.fill('two words')
    await box.press('Enter')
    await expect(page).toHaveURL(/[?&]var-who=two(\+|%20)words(&|$)/)
    await expect(page.getByTestId('text-panel')).toContainText('who is two words')
  })

  test("a query variable offers the store's label values and a pick is in the panel's query", async ({ page }) => {
    test.skip(jobs.length === 0, `the Prometheus of ${CLUSTER} answered no job label for up`)
    const reads = watchRangeReads(page)
    await view(page)
    const picker = page.getByTestId('dashboard-variable-job')
    await expect(picker).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboard-variable-note')).toHaveCount(0)
    await expect.poll(hasRead(reads, `up{job="${jobs[0]}"}`), { timeout: 30_000 }).toBe(true)
    await picker.click()
    for (const job of jobs.slice(0, 5)) await expect(page.getByRole('option', { name: job, exact: true })).toBeAttached()
    const other = jobs.find((j) => j !== jobs[0])
    if (other) {
      await page.getByRole('option', { name: other, exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`[?&]var-job=${encodeURIComponent(other).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
      await expect.poll(hasRead(reads, `up{job="${other}"}`), { timeout: 30_000 }).toBe(true)
    }
  })
})
