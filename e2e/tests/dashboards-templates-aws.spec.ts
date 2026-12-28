import { test, expect } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD, CLUSTER, Made, login, moduleOff, bearer, stamp } from './dashboards-crud-support'

// The four AWS resource templates open with data in every panel: account, region and resource start on All. It needs a
// CloudWatch exporter's series in the cluster's Prometheus (scripts/kind-aws-metrics.sh is a stand-in) and skips without.
// E2E_AWS_CLUSTER names the registered cluster that has them, when it is not the one of the other dashboard specs.
const IDS = ['aws-alb', 'aws-nlb', 'aws-nat', 'aws-rds']
const AWS_CLUSTER = process.env.E2E_AWS_CLUSTER || CLUSTER

test.describe('dashboards: AWS templates', () => {
  let admin = ''
  let skip = ''
  const made = new Made()

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
  })

  // metric names have no break points: a card must hold its notes at a phone's width
  test('the cards keep their notes inside them at 390px', async ({ page }) => {
    test.skip(!!skip, skip)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/dashboards?tab=templates&cluster=${AWS_CLUSTER}`)
    const cards = page.getByTestId('template-card')
    await expect(cards.first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-testid="template-card"][data-state="unknown"]')).toHaveCount(0, { timeout: 30_000 })
    // a card wider than the list, or text wider than its card
    const wide = await cards.evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().right > e.closest('[data-testid="templates-tab"]')!.getBoundingClientRect().right + 1 || e.scrollWidth > e.clientWidth).map((e) => e.getAttribute('data-template')))
    expect(wide).toEqual([])
  })

  test('a dashboard made from each opens with a line in every panel', async ({ page, request }) => {
    test.skip(!!skip, skip)
    test.setTimeout(240_000)
    await page.setViewportSize({ width: 1280, height: 1800 })
    await page.goto(`/dashboards?tab=templates&cluster=${AWS_CLUSTER}`)
    const cards = IDS.map((id) => page.locator(`[data-testid="template-card"][data-template="${id}"]`))
    for (const card of cards) await expect(card).toHaveAttribute('data-state', /^(have|none|inUse)$/, { timeout: 30_000 })
    const states = await Promise.all(cards.map((card) => card.getAttribute('data-state')))
    // inUse: someone here already made a dashboard from it, so the data was there
    test.skip(states.includes('none'), `no CloudWatch exporter series in this cluster's Prometheus (${states.join(', ')}): run scripts/kind-aws-metrics.sh`)
    const res = await request.get('/api/v1/dashboards/templates', { headers: bearer(admin) })
    const items: { id: string; panels: number; dashboard: { metadata: Record<string, unknown> } }[] = (await res.json()).items
    for (const t of items.filter((x) => IDS.includes(x.id))) {
      const doc = await made.dashboard(request, admin, { ...t.dashboard, metadata: { ...t.dashboard.metadata, name: `${t.id}-e2e${stamp()}` } }, 'private', `From the template ${t.id}`)
      await page.goto(`/dashboards/${(doc.dashboard as unknown as { metadata: { id: string } }).metadata.id}?cluster=${AWS_CLUSTER}`)
      // every legend ends with the account and region of its line
      await expect(page.getByText(/^\d+ series from /), t.id).toHaveCount(t.panels, { timeout: 60_000 })
      await expect(page.getByText(/^No data/), t.id).toHaveCount(0)
    }
  })
})
