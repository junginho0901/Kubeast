import { test, expect, type APIRequestContext } from '@playwright/test'
import { sessionToken } from './session-token'
import { skipUnlessKit } from './kit-flag'

// A profile split by a label (GET /api/v1/obs/profiles/series) and the top functions with compare_before, against
// scripts/kind-*.sh with deploy/kind/profiles-pyroscope.yaml: runs only where the cluster `default` has a profile store.
// The shape of Pyroscope's SelectSeries answer was a guess when this was written: a store that answers another shape
// shows as a 502 naming it, and this spec then fails with that text, which is the thing to look at.

const ADMIN_EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const ADMIN_PASSWORD = process.env.E2E_USER_PASSWORD || ''
const STORE_CLUSTER = 'default'
const TYPE = 'process_cpu:cpu:nanoseconds:cpu:nanoseconds'
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Requested-With': 'XMLHttpRequest' })

test.describe('profile split', () => {
  let admin = ''
  let on = false

  test.beforeAll(async ({ request }) => {
    const res = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })
    expect(res.ok(), `admin login: ${res.status()}`).toBeTruthy()
    admin = sessionToken(res)
    const features = await (await request.get(`/api/v1/cluster/features?cluster=${STORE_CLUSTER}`, { headers: bearer(admin) })).json()
    on = !!features.profileStore?.enabled && features.profileStore.clusters?.includes(STORE_CLUSTER)
  })

  const get = (request: APIRequestContext, path: string) =>
    request.get(`/api/v1/obs/profiles/${path}${path.includes('?') ? '&' : '?'}cluster=${STORE_CLUSTER}`, { headers: bearer(admin), failOnStatusCode: false })

  test('series lists the values of a label with shares, largest first, at most 50', async ({ request }) => {
    // its waits add up to 240 s (120 + 120)
    test.setTimeout(270_000)
    skipUnlessKit('E2E_PROFILES', on ? '' : 'features.profileStore is off')
    await expect
      .poll(async () => (await (await get(request, 'types?since=1h')).json()).types?.map((t: { id: string }) => t.id) ?? [], { timeout: 120_000 })
      .toContain(TYPE)
    await expect
      .poll(async () => ((await (await get(request, `series?type=${TYPE}&by=service_name&since=1h`)).json()).items ?? []).map((i: { value: string }) => i.value), { timeout: 120_000 })
      .toEqual(expect.arrayContaining(['alloy-self', 'pyroscope-self']))
    const res = await get(request, `series?type=${TYPE}&by=service_name&since=1h`)
    expect(res.status(), await res.text()).toBe(200)
    const body = await res.json()
    expect(body.by).toBe('service_name')
    expect(body.items.length, JSON.stringify(body)).toBeGreaterThan(0)
    expect(body.items.length).toBeLessThanOrEqual(50)
    if (!body.noTotals) {
      expect(body.items.every((i: { total: number }) => i.total > 0), JSON.stringify(body)).toBe(true)
      const shares = body.items.map((i: { pct: number }) => i.pct)
      expect([...shares].sort((a, b) => b - a)).toEqual(shares)
    }
  })

  test('a label that is no label name is a 400, and top with compare_before gives each function its earlier share', async ({ request }) => {
    skipUnlessKit('E2E_PROFILES', on ? '' : 'features.profileStore is off')
    expect((await get(request, `series?type=${TYPE}&by=a%22%7D&since=1h`)).status()).toBe(400)
    expect((await get(request, `top?type=${TYPE}&compare_before=1w&since=30m`)).status()).toBe(400)
    const top = await (await get(request, `top?type=${TYPE}&service=pyroscope-self&since=30m&limit=5&compare_before=30m`)).json()
    expect(top.functions.length).toBeGreaterThan(0)
    if (!top.before_empty) for (const f of top.functions) expect(typeof f.before_self_pct).toBe('number')
  })

  // the screen: the split's values with their shares, two ticked, and the compare button that needs exactly two
  test('the Profiles screen splits by a label, lists its values with shares, and Compare waits for two ticked', async ({ page }) => {
    // its waits add up to 120 s (30 + 30 + 60)
    test.setTimeout(150_000)
    skipUnlessKit('E2E_PROFILES', on ? '' : 'features.profileStore is off')
    await page.goto(`/profiles?cluster=${STORE_CLUSTER}`)
    const by = page.getByTestId('profiles-split-by')
    await expect(by).toBeVisible({ timeout: 30_000 })
    // the console's dropdown: opening it starts the label read, and the values come in as options of its list
    await by.click()
    await page.getByRole('option', { name: 'service_name', exact: true }).click({ timeout: 30_000 })
    await expect(by).toContainText('service_name')
    await expect(page.getByTestId('profiles-pick-two')).toBeVisible()
    await expect(page.getByTestId('profiles-split-compare')).toBeDisabled()
    await page.getByTestId('profiles-split-run').click()
    const list = page.getByTestId('profiles-split-list')
    await expect(list).toBeVisible({ timeout: 60_000 })
    const picks = list.getByTestId('profiles-split-pick')
    test.skip((await picks.count()) < 2, 'the store holds fewer than two values of service_name')
    await picks.nth(0).check()
    await picks.nth(1).check()
    await expect(page.getByTestId('profiles-pick-two')).toHaveCount(0)
    await expect(page.getByTestId('profiles-split-compare')).toBeEnabled()
    await picks.nth(1).uncheck()
    await expect(page.getByTestId('profiles-split-compare')).toBeDisabled()
  })
})
