import { test, expect, type Page } from '@playwright/test'

// The "Service context" lines of a Deployment's window (serviceKnowledge.enabled). The feature flag and the answer of
// /cluster/service-context are STOOD IN in the browser (page.route): the answer's shape is k8s-service's ServiceContext,
// and what the values may be is its Go tests'. What is proved is what the screen draws of them, and that a console
// with the feature off asks nothing. Nothing is written anywhere.

const EMAIL = process.env.E2E_USER_EMAIL || 'admin'
const PASSWORD = process.env.E2E_USER_PASSWORD || ''
const ADDRESS = `/?cluster=self&detail=${encodeURIComponent('Deployment/kube-system/coredns')}`
const FEATURES = /\/api\/v1\/cluster\/features(\?|$)/
const CONTEXT = /\/api\/v1\/cluster\/service-context\?/

const ANSWER = {
  found: true,
  owner: { value: '<img src=x onerror=alert(1)>', source: 'annotation' },
  runbook: { value: 'https://wiki.example.com/coredns', source: 'annotation' },
  slo_mismatch: false,
  slo_truncated: false,
  slo_unread: [],
  invalid: ['tier'],
  keys: { owner: 'service.kubeast.io/owner', tier: 'service.kubeast.io/tier' },
}

async function signIn(page: Page) {
  const res = await page.request.post('/api/v1/auth/login', { data: { email: EMAIL, password: PASSWORD }, headers: { 'X-Requested-With': 'XMLHttpRequest' } })
  expect(res.ok()).toBe(true)
}

async function standIn(page: Page, on: boolean, asked: string[]) {
  await page.route(FEATURES, async (route) => {
    const res = await route.fetch()
    const { serviceKnowledge: _real, ...features } = await res.json()
    await route.fulfill({ response: res, json: on ? { ...features, serviceKnowledge: { enabled: true } } : features })
  })
  await page.route(CONTEXT, async (route) => {
    asked.push(route.request().url())
    await route.fulfill({ json: ANSWER })
  })
}

test.describe('service context in a workload window', () => {
  test('draws what was declared as letters and one link, asking once', async ({ page }) => {
    const asked: string[] = []
    await signIn(page)
    await standIn(page, true, asked)
    await page.goto(ADDRESS)
    const section = page.getByTestId('service-context')
    await expect(section).toContainText('<img src=x onerror=alert(1)>')
    await expect(section.locator('img')).toHaveCount(0)
    await expect(section.getByRole('link')).toHaveAttribute('href', 'https://wiki.example.com/coredns')
    await expect(section).toContainText('Not a valid value, or it looks like a credential')
    await expect(section.getByTestId('service-context-copy')).toBeVisible()
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('resource_type=deployments')
  })

  test('with the feature off there is no line and no request', async ({ page }) => {
    const asked: string[] = []
    await signIn(page)
    await standIn(page, false, asked)
    await page.goto(ADDRESS)
    await expect(page.getByText('Basic info')).toBeVisible()
    await expect(page.getByTestId('service-context')).toHaveCount(0)
    expect(asked).toHaveLength(0)
  })
})
