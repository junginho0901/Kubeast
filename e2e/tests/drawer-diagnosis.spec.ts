import { test, expect } from '@playwright/test'

// The Pod drawer's "What is wrong" section is made from the describe answer alone. The answers are made in the browser
// (nothing on the cluster is created or changed): a Pod whose image cannot be pulled and a Pending Pod the scheduler
// could not place; a healthy Pod has no section, and a Pod whose events could not be listed says so.

const DRAWER = '[data-testid="resource-drawer"]'
const REASON = 'e2e stand-in: events forbidden'

const base = (name: string, extra: Record<string, unknown>) => ({
  name,
  namespace: 'default',
  phase: 'Running',
  status: 'Running',
  ready: '1/1',
  restart_count: 0,
  labels: {},
  annotations: {},
  conditions: [{ type: 'PodScheduled', status: 'True' }],
  containers: [{ name: 'app', image: 'registry.example/app:1', ready: true, restart_count: 0, state: { running: {} }, last_state: {}, resources: {} }],
  init_containers: [],
  events: [],
  ...extra,
})

async function open(page: import('@playwright/test').Page, name: string, answer: Record<string, unknown>) {
  await page.route((u) => u.pathname === `/api/v1/cluster/namespaces/default/pods/${name}/describe`, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: answer }) : route.fallback())
  // the drawer reads the object itself too, and says a Pod the cluster does not have is gone
  await page.route((u) => u.pathname === '/api/v1/cluster/resources/json' && u.searchParams.get('resource_name') === name, (route) =>
    route.fulfill({ json: { apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace: 'default', uid: `uid-${name}`, creationTimestamp: '2026-11-01T00:00:00Z' }, spec: { containers: [{ name: 'app', image: 'registry.example/app:1' }] } } }))
  await page.goto(`/?cluster=self&detail=${encodeURIComponent(`Pod/default/${name}`)}`)
  return page.locator(DRAWER).last()
}

test('a Pod that cannot pull its image says which image and which Secrets, in the cluster\'s words', async ({ page }) => {
  const drawer = await open(page, 'e2e-bad-image', base('e2e-bad-image', {
    phase: 'Pending',
    status: 'ImagePullBackOff',
    image_pull_secrets: ['regcred'],
    containers: [{ name: 'app', image: 'registry.example/app:typo', ready: false, restart_count: 0, state: { waiting: { reason: 'ImagePullBackOff', message: 'Back-off pulling image "registry.example/app:typo"' } }, last_state: {}, resources: {} }],
  }))
  const section = drawer.getByTestId('drawer-diagnosis')
  await expect(section).toBeVisible({ timeout: 30_000 })
  const line = section.getByTestId('diagnosis-image')
  await expect(line).toContainText('ImagePullBackOff')
  await expect(line).toContainText('Back-off pulling image "registry.example/app:typo"')
  await expect(line).toContainText('registry.example/app:typo')
  await expect(line.getByRole('button', { name: 'regcred' })).toBeVisible()
})

test('a Pending Pod the scheduler could not place says the scheduler\'s message and the claims it uses', async ({ page }) => {
  const drawer = await open(page, 'e2e-unschedulable', base('e2e-unschedulable', {
    phase: 'Pending',
    status: 'Pending',
    conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: '0/1 nodes are available: 1 Insufficient cpu.' }],
    containers: [{ name: 'app', image: 'registry.example/app:1', state: { waiting: { reason: 'ContainerCreating' } }, resources: {} }],
    volumes: [{ name: 'data', pvc: 'e2e-data' }],
  }))
  const line = drawer.getByTestId('diagnosis-unscheduled')
  await expect(line).toBeVisible({ timeout: 30_000 })
  await expect(line).toContainText('0/1 nodes are available: 1 Insufficient cpu.')
  await expect(line.getByRole('button', { name: 'e2e-data' })).toBeVisible()
})

test('a healthy Pod has no section, and a Pod whose events could not be read says so', async ({ page }) => {
  const healthy = await open(page, 'e2e-healthy', base('e2e-healthy', {}))
  await expect(healthy.getByTestId('pod-drawer-status')).toBeVisible({ timeout: 30_000 })
  await expect(healthy.getByTestId('drawer-diagnosis')).toHaveCount(0)

  const blind = await open(page, 'e2e-no-events', base('e2e-no-events', { events: undefined, events_error: REASON }))
  await expect(blind.getByTestId('diagnosis-events-error')).toContainText(REASON, { timeout: 30_000 })
})
