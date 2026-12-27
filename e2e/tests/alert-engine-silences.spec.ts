import { test, expect, type Page } from '@playwright/test'

// The engine's Silences tab (chart alerting.mode c): a silence is made with the conditions and length typed, and ended
// after asking. The kind kit runs mode a, so as in alert-engine.spec.ts the features answer and the engine's API are
// answered here: this holds the screen and what it sends, not the engine.

interface Silence { id: string; cluster_id: string; matchers: unknown[]; comment: string; created_by: string; created_at: string; ends_at: string; ended: boolean }
interface Sent { method: string; path: string; cluster: string | null; body: Record<string, unknown> | null }

async function engineMode(page: Page, sent: Sent[], status: Record<string, unknown> = {}) {
  const silences: Silence[] = []
  await page.route('**/api/v1/cluster/features**', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), alerting: { mode: 'c' } } })
  })
  await page.route('**/api/v1/alertengine/**', async (route) => {
    const url = new URL(route.request().url())
    const method = route.request().method()
    if (method !== 'GET') sent.push({ method, path: url.pathname, cluster: url.searchParams.get('cluster'), body: route.request().postDataJSON() })
    if (url.pathname.endsWith('/status')) return route.fulfill({ json: { last_pass_at: null, rules: 0, missed_total: 0, stale: false, default_contact: true, watchdog: true, ...status } })
    if (method === 'POST' && url.pathname.endsWith('/silences')) {
      const body = route.request().postDataJSON()
      const made: Silence = { id: 's1', cluster_id: body.cluster_id, matchers: body.matchers, comment: body.comment, created_by: 'admin', created_at: new Date().toISOString(), ends_at: new Date(Date.now() + body.duration_minutes * 60_000).toISOString(), ended: false }
      silences.push(made)
      return route.fulfill({ json: made })
    }
    if (method === 'DELETE') {
      silences.forEach((s) => { if (url.pathname.endsWith(`/silences/${s.id}`)) s.ended = true })
      return route.fulfill({ status: 204 })
    }
    if (url.pathname.endsWith('/silences')) return route.fulfill({ json: { items: silences, total: silences.length } })
    return route.fulfill({ json: { items: [], total: 0 } })
  })
  await page.goto('/alerts?cluster=self')
  await page.getByTestId('alert-tab-engine-silences').click()
  await expect(page.getByTestId('engine-silences')).toBeVisible()
}

test.describe('Alerts → engine silences', () => {
  test('a silence is made from conditions, length and comment, and ended after asking', async ({ page }) => {
    const sent: Sent[] = []
    await engineMode(page, sent)
    await page.getByTestId('engine-silence-new').click()
    const window = page.getByTestId('engine-silence-window')
    const save = page.getByTestId('engine-silence-save')
    await expect(save).toBeDisabled()
    await page.getByTestId('engine-silence-comment').fill('e2e window')
    await page.getByTestId('engine-silence-conditions').fill('severity critical')
    await expect(save, 'a line that is no condition').toBeDisabled()
    await page.getByTestId('engine-silence-conditions').fill('severity="critical"\nnamespace=~kube-.*')
    const day = window.getByRole('button', { name: /24/ })
    await day.click()
    await expect(day).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('engine-silence-alertmanager')).toHaveCount(0)
    await save.click()
    await expect(window).toHaveCount(0)

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ method: 'POST', path: '/api/v1/alertengine/silences', cluster: 'self' })
    expect(sent[0].body).toEqual({
      cluster_id: 'self', duration_minutes: 1440, comment: 'e2e window',
      matchers: [{ name: 'severity', value: 'critical', isRegex: false, isEqual: true }, { name: 'namespace', value: 'kube-.*', isRegex: true, isEqual: true }],
    })
    const row = page.getByTestId('engine-silence-s1')
    await expect(row).toContainText('severity=critical')
    await expect(row).toContainText('namespace=~kube-.*')
    await expect(row).toContainText('e2e window')

    // cancelling the question ends nothing
    await row.getByTestId('engine-silence-end').click()
    await page.getByTestId('confirm-dialog').getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByTestId('confirm-dialog')).toHaveCount(0)
    expect(sent).toHaveLength(1)
    await row.getByTestId('engine-silence-end').click()
    await page.getByTestId('confirm-dialog-ok').click()
    await expect(row.getByTestId('engine-silence-end')).toHaveCount(0)
    expect(sent[1]).toMatchObject({ method: 'DELETE', path: '/api/v1/alertengine/silences/s1', cluster: 'self' })
  })

  test('the window says an Alertmanager contact point still gets every alert', async ({ page }) => {
    await engineMode(page, [], { alertmanager_contact: true })
    await page.getByTestId('engine-silence-new').click()
    await expect(page.getByTestId('engine-silence-alertmanager')).toContainText('Alertmanager')
  })
})
