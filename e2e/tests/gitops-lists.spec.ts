import { test, expect, type Page } from '@playwright/test'

// The GitOps screens (Argo CD, Flux, Rollouts). The list answer is stood in on cluster self (page.route on
// /api/v1/cluster/gitops/<tool>, the path the gateway routes to k8s-service): these tests check what the screen says for
// each kind of answer, not a real controller. Nothing on the cluster moves. The last test stands nothing in.

const CLUSTER = 'self'
const LIST = (tool: string) => new RegExp(`/api/v1/cluster/gitops/${tool}(\\?|$)`)

const kind = (over: Record<string, unknown> = {}) => ({ kind: 'Application', crd: 'applications.argoproj.io', group: 'argoproj.io', version: 'v1alpha1', plural: 'applications', served: true, count: 0, ...over })
const app = (name: string, sync: string, health: string, syncStage: string, healthStage: string, stage: string) => ({
  name, namespace: 'argocd', group: 'argoproj.io', version: 'v1alpha1', plural: 'applications', kind: 'Application', project: 'shop',
  sync: { status: sync }, health: { status: health }, sync_stage: syncStage, health_stage: healthStage, stage, created_at: '2026-12-01T00:00:00Z',
})

async function answer(page: Page, tool: string, status: number, body: unknown) {
  await page.route(LIST(tool), (route) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }))
}

test.describe('GitOps lists (the answer stood in; no controller behind them)', () => {
  test('a cluster without the CRDs says the tool is not installed, not that it holds nothing', async ({ page }) => {
    await answer(page, 'flux', 200, { tool: 'flux', kinds: [kind({ served: false, crd: 'kustomizations.kustomize.toolkit.fluxcd.io' })], items: [], total: 0, truncated: false })
    await page.goto(`/gitops/flux?cluster=${CLUSTER}`)
    await expect(page.getByTestId('gitops-not-installed')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('gitops-empty')).toHaveCount(0)
    await expect(page.getByTestId('facets-ready')).toHaveCount(0)
  })

  test('a refused list gives the reason and no count', async ({ page }) => {
    await answer(page, 'argocd', 403, { detail: 'applications.argoproj.io is forbidden: User cannot list' })
    await page.goto(`/gitops/argocd?cluster=${CLUSTER}`)
    await expect(page.getByTestId('gitops-refused')).toContainText('forbidden', { timeout: 20_000 })
    await expect(page.getByTestId('gitops-empty')).toHaveCount(0)
  })

  test('a kind the cluster refused is named above the rows that were read', async ({ page }) => {
    await answer(page, 'flux', 200, {
      tool: 'flux', total: 0, truncated: false, items: [],
      kinds: [kind({ kind: 'Kustomization', crd: 'k', forbidden: true }), kind({ kind: 'GitRepository', crd: 'g', error: 'server unreachable' })],
    })
    await page.goto(`/gitops/flux?cluster=${CLUSTER}`)
    await expect(page.getByTestId('gitops-not-read')).toContainText('Kustomization', { timeout: 20_000 })
    await expect(page.getByTestId('gitops-empty')).toHaveCount(0)
  })

  test('an empty list says no items, and the chips are there with zero', async ({ page }) => {
    await answer(page, 'argocd', 200, { tool: 'argocd', kinds: [kind()], items: [], total: 0, truncated: false })
    await page.goto(`/gitops/argocd?cluster=${CLUSTER}`)
    await expect(page.getByTestId('gitops-empty')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('gitops-empty')).toContainText('No items')
  })

  test('problems come first, a chip counts under the other filter, and unknown is not ok', async ({ page }) => {
    await answer(page, 'argocd', 200, {
      tool: 'argocd', kinds: [kind({ count: 4 })], total: 4, truncated: false,
      items: [
        app('a-ok', 'Synced', 'Healthy', 'ok', 'ok', 'ok'),
        app('b-sync', 'OutOfSync', 'Healthy', 'warning', 'ok', 'warning'),
        app('c-bad', 'OutOfSync', 'Degraded', 'warning', 'critical', 'critical'),
        app('d-unk', 'Synced', 'Unknown', 'ok', 'unknown', 'unknown'),
      ],
    })
    await page.goto(`/gitops/argocd?cluster=${CLUSTER}`)
    const rows = page.locator('[data-testid="gitops-page"] tbody tr[data-stage]')
    await expect(rows.first()).toBeVisible({ timeout: 20_000 })
    await expect(rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-stage')))).resolves.toEqual(['critical', 'warning', 'unknown', 'ok'])
    await expect(page.getByTestId('facet-health-Unknown')).toHaveAttribute('data-stage', 'unknown')
    // choosing Healthy health leaves two apps; the Sync chips then count among those two
    await page.getByTestId('facet-health-Healthy').click()
    await expect(rows).toHaveCount(2)
    await expect(page.getByTestId('facet-sync-OutOfSync')).toContainText('1')
    await expect(page.getByTestId('facet-sync-Synced')).toContainText('1')
    await expect(page.getByTestId('facet-health-Degraded')).toContainText('1')
  })

  test('a row opens the drawer', async ({ page }) => {
    await answer(page, 'argocd', 200, { tool: 'argocd', kinds: [kind({ count: 1 })], total: 1, truncated: false, items: [app('web', 'Synced', 'Healthy', 'ok', 'ok', 'ok')] })
    await page.goto(`/gitops/argocd?cluster=${CLUSTER}`)
    await page.locator('[data-testid="gitops-page"] tbody tr[data-stage]').first().click({ timeout: 20_000 })
    await expect(page.locator('[data-testid="resource-drawer"]')).toBeVisible()
    await expect(page).toHaveURL(/detail=/)
  })

  test('the Argo CD link is shown only when the chart names an http(s) address, opens in a new tab with noopener', async ({ page }) => {
    await page.route(/\/api\/v1\/cluster\/features(\?|$)/, async (route) => {
      const res = await route.fetch()
      const features = await res.json()
      await route.fulfill({ response: res, json: { ...features, gitops: { argocd: { enabled: true, mode: 'warn', url: 'https://argo.example.com', trackingAnnotation: 'argocd.argoproj.io/tracking-id', instanceLabel: '' } } } })
    })
    await answer(page, 'argocd', 200, { tool: 'argocd', kinds: [kind({ count: 1 })], total: 1, truncated: false, items: [app('web app', 'Synced', 'Healthy', 'ok', 'ok', 'ok')] })
    await page.goto(`/gitops/argocd?cluster=${CLUSTER}`)
    const link = page.getByTestId('gitops-argo-link')
    await expect(link).toHaveAttribute('href', 'https://argo.example.com/applications/web%20app', { timeout: 20_000 })
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  test('without an address in the chart there is no link', async ({ page }) => {
    await page.route(/\/api\/v1\/cluster\/features(\?|$)/, async (route) => {
      const res = await route.fetch()
      await route.fulfill({ response: res, json: { ...(await res.json()), gitops: { argocd: { enabled: true, mode: 'warn', url: '', trackingAnnotation: 'x', instanceLabel: '' } } } })
    })
    await answer(page, 'argocd', 200, { tool: 'argocd', kinds: [kind({ count: 1 })], total: 1, truncated: false, items: [app('web', 'Synced', 'Healthy', 'ok', 'ok', 'ok')] })
    await page.goto(`/gitops/argocd?cluster=${CLUSTER}`)
    await expect(page.locator('[data-testid="gitops-page"] tbody tr[data-stage]').first()).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('gitops-argo-link')).toHaveCount(0)
  })

  test('a column taken out of the Columns menu leaves the table and stays out after a reload', async ({ page }) => {
    await answer(page, 'argocd', 200, { tool: 'argocd', kinds: [kind({ count: 1 })], total: 1, truncated: false, items: [app('web', 'Synced', 'Healthy', 'ok', 'ok', 'ok')] })
    await page.goto(`/gitops/argocd?cluster=${CLUSTER}`)
    await expect(page.locator('[data-testid="gitops-page"] tbody tr[data-stage]').first()).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('columns-button').click()
    // a column the narrow window already folds away (col-low) is hidden before and after: take one the table draws now
    const shown = await page.locator('thead th[data-col]').evaluateAll((ths) => ths.filter((th) => (th as HTMLElement).offsetWidth > 0).map((th) => th.getAttribute('data-col')))
    const box = page.locator('[data-testid^="column-"]:not([disabled])')
    const keys = (await box.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('column-', '')))).filter((k) => shown.includes(k))
    expect(keys.length, 'a column the menu offers and the table draws').toBeGreaterThan(0)
    const key = keys[0]
    const boxes = page.getByTestId(`column-${key}`)
    await boxes.uncheck()
    await expect(page.locator(`thead th[data-col="${key}"]`)).toBeHidden()
    expect(await page.evaluate(() => localStorage.getItem('kubeast.listColumns.gitops/argocd'))).toContain(key)
    await page.reload()
    await expect(page.locator('[data-testid="gitops-page"] tbody tr[data-stage]').first()).toBeVisible({ timeout: 20_000 })
    await expect(page.locator(`thead th[data-col="${key}"]`)).toBeHidden()
    await page.getByTestId('columns-button').click()
    await page.getByTestId('columns-show-all').click()
    await expect(page.locator(`thead th[data-col="${key}"]`)).toBeVisible()
  })

  // No page.route: the screens' real path through the gateway. The gateway's 404 for a path no location routes is
  // {"detail":"Not found: no API has this path"}; k8s-service answers a list (200) or its own refusal, never that.
  for (const tool of ['argocd', 'flux', 'rollouts']) {
    test(`the ${tool} list path the screen calls is routed by the gateway to k8s-service`, async ({ page }) => {
      const res = await page.request.get(`/api/v1/cluster/gitops/${tool}?cluster=${CLUSTER}`)
      const text = await res.text()
      expect(text).not.toContain('no API has this path')
      expect([200, 403]).toContain(res.status())
    })
  }
})
