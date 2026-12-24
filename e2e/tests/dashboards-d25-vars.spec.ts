import { test, expect } from '@playwright/test'
import { CLUSTER, bearer, createDashboard, dashboardOf, login, moduleOff, prom, readDashboard, removeDashboard, stamp } from './dashboards-ui-support'

// The variable, filter, time zone and lock changes of the dashboard 25 (DASH25 D-B): a variable whose list the store cut is searched in the store
// while typing, one ad hoc filter holds several values, the reset button and Back, a person's own time zone, and a locked dashboard that offers no
// edit until it is unlocked. Read only on the store; the dashboards it makes are its own and are removed at the end (the locked one unlocked first).
// It skips with the reason where the dashboards module is off.

test.describe('dashboards 25 · variables, filters, zone, lock', () => {
  test.use({ timezoneId: 'UTC' })
  let admin = ''
  let skip = ''
  const made: string[] = []
  let varsId = ''
  let lockedId = ''
  const tag = stamp()

  test.beforeAll(async ({ request }) => {
    admin = await login(request)
    skip = await moduleOff(request, admin)
    if (skip) return
    const base = { time: { from: 'now-1h', to: 'now' }, panels: { one: { kind: 'stat', title: 'One', queries: [prom('A', 'vector(1)', true)] }, metric: { kind: 'stat', title: 'Metric', queries: [prom('A', 'count({__name__=~"$metric"})', true)] } }, layout: { items: [{ panel: 'one', x: 0, y: 0, w: 8, h: 5 }, { panel: 'metric', x: 8, y: 0, w: 8, h: 5 }] } }
    // a variable on every metric name: a store that holds a cluster's metrics holds more than the 200 a list keeps
    varsId = (await createDashboard(request, admin, dashboardOf(`e2e-d25-vars-${tag}`, `E2E d25 vars ${tag}`, {
      ...base,
      variables: [
        { name: 'metric', label: 'Metric', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: '__name__', expr: '' } },
        { name: 'filters', label: 'Filters', kind: 'adhoc' },
      ],
    }), 'e2e d25 vars')).id
    made.push(varsId)
    lockedId = (await createDashboard(request, admin, dashboardOf(`e2e-d25-lock-${tag}`, `E2E d25 lock ${tag}`, { ...base, ext: { editable: false } }), 'e2e d25 lock')).id
    made.push(lockedId)
  })

  test.afterAll(async ({ request }) => {
    for (const id of made) {
      // a locked dashboard is deleted only after the one patch that lifts the lock
      const now = await readDashboard(request, admin, id).catch(() => null)
      if (now && now.dashboard.spec?.ext?.editable === false) {
        await request.patch(`/api/v1/dashboards/${id}`, { headers: bearer(admin), data: { version: now.dashboard.metadata.version, operations: [{ op: 'add', path: '/spec/ext/editable', value: true }] } })
      }
      await removeDashboard(request, admin, id)
    }
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  test('a cut list is searched in the store and the found value can be picked', async ({ page, request }) => {
    // a word whose matches include a name the page's list (the store's first values) does not hold: the search shows only such names
    const read = async (selector?: string): Promise<string[]> => {
      const res = await request.get(`/api/v1/obs/prometheus/labels?${new URLSearchParams({ cluster: CLUSTER, label: '__name__', since: '3600s', ...(selector ? { selector } : {}) })}`, { headers: bearer(admin), failOnStatusCode: false })
      return res.ok() ? ((await res.json()).values ?? []) : []
    }
    const listed = new Set(await read())
    let word = ''
    for (const w of ['node_cpu', 'node_memory', 'node_network', 'container_', 'kube_pod', 'kubelet_', 'apiserver_', 'go_', 'process_', 'etcd_']) {
      if ((await read(`{__name__=~"(?i).*${w}.*"}`)).some((n) => !listed.has(n))) { word = w; break }
    }
    test.skip(word === '', 'every metric name of the store is on the list')
    await page.goto(`/dashboards/${varsId}?cluster=${CLUSTER}`)
    const picker = page.getByTestId('dashboard-variable-metric')
    await expect(picker).toBeVisible({ timeout: 20_000 })
    await picker.click()
    test.skip(await page.getByTestId('choice-cut').count() === 0, 'the store holds no more metric names than a list keeps')
    await page.getByRole('searchbox').fill(word)
    await expect(page.getByTestId('choice-found')).toBeVisible({ timeout: 10_000 })
    await page.getByTestId('choice-found').locator('[data-pick]').first().click()
    await expect(page).toHaveURL(/var-metric=/)
  })

  test('two values go into one filter and the address holds them as one entry', async ({ page }) => {
    await page.goto(`/dashboards/${varsId}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-variable-filters')).toBeVisible({ timeout: 20_000 })
    await page.getByLabel(/^(Label|라벨)/i).first().fill('namespace')
    const value = page.getByTestId('dashboard-variable-filters').getByLabel(/^(Value|값)$/)
    await value.fill('kube-system')
    await page.getByTestId('adhoc-add-value').click()
    await value.fill('default')
    await page.getByTestId('adhoc-add').click()
    await expect(page).toHaveURL(/var-filters=namespace(%7C|\|)(=|%3D)__gfp__(%7C|\|)kube-system(%7C|\|)default/)
    await expect(page.getByTestId('adhoc-chip-edit')).toHaveCount(1)
  })

  test('reset takes out the picked values, keeps the range, and Back brings them again', async ({ page }) => {
    await page.goto(`/dashboards/${varsId}?cluster=${CLUSTER}&from=now-6h&to=now&var-metric=up`)
    const reset = page.getByTestId('dashboard-variables-reset')
    await expect(reset).toBeVisible({ timeout: 20_000 })
    await reset.click()
    await expect(page).not.toHaveURL(/var-metric=/)
    await expect(page).toHaveURL(/from=now-6h/)
    await page.goBack()
    await expect(page).toHaveURL(/var-metric=up/)
  })

  test('a dashboard with no zone of its own is drawn in the zone kept on this browser', async ({ page }) => {
    // the offset is shown only where the zone differs from the browser's own: the browser is put on UTC, the kept zone is Seoul
    await page.addInitScript(() => localStorage.setItem('kubeast.timeZone', 'Asia/Seoul'))
    await page.goto(`/dashboards/${varsId}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-time-offset')).toContainText(/9/, { timeout: 20_000 })
    // the address wins: the browser's own zone asked for in it
    await page.goto(`/dashboards/${varsId}?cluster=${CLUSTER}&tz=browser`)
    await expect(page.getByTestId('dashboard-time-range')).toBeVisible()
    await expect(page.getByTestId('dashboard-time-offset')).toHaveCount(0)
  })

  test('a locked dashboard offers no edit, and Unlock brings it back', async ({ page }) => {
    await page.goto(`/dashboards/${lockedId}?cluster=${CLUSTER}`)
    await expect(page.getByTestId('dashboard-locked')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('dashboard-edit')).toHaveCount(0)
    await page.getByTestId('dashboard-unlock').click()
    await page.getByRole('alertdialog').getByRole('button', { name: /unlock|잠금 풀기/i }).click()
    await expect(page.getByTestId('dashboard-locked')).toHaveCount(0, { timeout: 20_000 })
    await expect(page.getByTestId('dashboard-edit')).toBeVisible()
  })
})
