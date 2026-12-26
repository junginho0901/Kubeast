import { test, expect, type Page } from '@playwright/test'

// The "Service context" block of an alert investigation's report. The stored investigation (the list and the one report)
// is STOOD IN in the browser (page.route), so no alert, model or workload is needed: what the server keeps is
// ai-service's tests. What is proved is what the dialog draws of it. Nothing is written anywhere.

const EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const PASSWORD = process.env.E2E_USER_PASSWORD || ''
const ID = 'e2e-service-context'
const LIST = /\/api\/v1\/ai\/investigations(\?|$)/
const ONE = new RegExp(`/api/v1/ai/investigations/${ID}(\\?|$)`)

const ROW = {
  id: ID, cluster: 'self', alertname: 'E2EServiceContext', severity: 'warning', namespace: 'shop', status: 'done', skip_reason: '',
  received_at: '2026-01-01T00:00:00Z', started_at: '2026-01-01T00:00:01Z', finished_at: '2026-01-01T00:00:09Z', repeat_count: 0,
  last_seen_at: '2026-01-01T00:00:00Z', model: 'stand-in', total_tokens: 2, iterations: 1, tool_call_count: 0, duration_ms: 8000,
}
const REPORT = {
  ...ROW, fingerprint: 'e2e', labels: { alertname: 'E2EServiceContext', deployment: 'web' }, annotations: {}, starts_at: null,
  generator_url: '', alertmanager_url: '', provider: '', prompt_tokens: 1, completion_tokens: 1, tool_calls: [], report: 'Stand-in report.', error: '',
}
const TARGET = { resource_type: 'deployments', namespace: 'shop', name: 'web' }
const LONG = `team-${'x'.repeat(200)}`
const RUNBOOK = `https://wiki.example.com/${'runbook-'.repeat(30)}web`

async function open(page: Page, context?: Record<string, unknown>) {
  const res = await page.request.post('/api/v1/auth/login', { data: { email: EMAIL, password: PASSWORD }, headers: { 'X-Requested-With': 'XMLHttpRequest' } })
  expect(res.ok()).toBe(true)
  await page.route(LIST, (route) => route.fulfill({ json: { items: [ROW], total: 1 } }))
  await page.route(ONE, (route) => route.fulfill({ json: context ? { ...REPORT, service_context: context } : REPORT }))
  await page.goto(`/admin/investigations?id=${ID}`)
  const modal = page.getByTestId('investigation-modal')
  await expect(modal.getByTestId('investigation-report')).toBeVisible()
  return modal
}

test.describe('service context in an investigation report (not run yet)', () => {
  test('draws what was kept as letters and one link', async ({ page }) => {
    const modal = await open(page, {
      target: TARGET,
      owner: { value: '<img src=x onerror=alert(1)>', source: 'annotation' },
      runbook: { value: 'https://wiki.example.com/web', source: 'annotation' },
      invalid: ['tier'],
      read_at: '2026-01-01T00:00:01Z',
    })
    const section = modal.getByTestId('investigation-service-context')
    await expect(section).toContainText('shop/web (deployments)')
    await expect(section).toContainText('<img src=x onerror=alert(1)>')
    await expect(section.locator('img')).toHaveCount(0)
    await expect(section.getByRole('link')).toHaveAttribute('href', 'https://wiki.example.com/web')
    // target, owner, tier (named invalid) and runbook; the lifecycle nobody declared has no row
    await expect(section.locator('dt')).toHaveCount(4)
  })

  test('a report with nothing kept has no block, and a field with no value has no row', async ({ page }) => {
    const without = await open(page)
    await expect(without.getByTestId('investigation-service-context')).toHaveCount(0)

    await page.unrouteAll()
    const only = await open(page, { target: TARGET, owner: { value: 'team-web', source: 'label' }, read_at: '2026-01-01T00:00:01Z' })
    await expect(only.getByTestId('investigation-service-context').locator('dt')).toHaveCount(2)
  })

  test('long values stay inside a 390px window', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const modal = await open(page, {
      target: TARGET,
      owner: { value: LONG, source: 'annotation' },
      runbook: { value: RUNBOOK, source: 'annotation' },
      read_at: '2026-01-01T00:00:01Z',
    })
    const section = modal.getByTestId('investigation-service-context')
    await expect(section).toContainText(LONG)
    const over = await section.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(over).toBeLessThanOrEqual(0)
    const box = await section.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  })
})
