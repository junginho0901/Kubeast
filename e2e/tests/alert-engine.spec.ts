import { test, expect, type Page } from '@playwright/test'

// The Alerts screen's engine tabs (chart alerting.mode c). The kind kit runs mode a, so the features answer and the
// engine's API are answered here: this holds the screens, not the engine.

const rule = {
  id: 'r1', cluster_id: 'self', kind: 'metric', name: 'EngineProbe', store_name: 's', expr: 'vector(1)', for_s: 0, keep_firing_for_s: 0, interval_s: 60,
  labels: {}, annotations: {}, severity: 'warning', no_data_state: 'ok', error_state: 'error', enabled: true, owner_user_id: 'u1', version: 1,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', health: 'ok',
}

// the bodies the rule window sent, by path
async function engineMode(page: Page, sent: { path: string; body: Record<string, unknown> }[] = []) {
  await page.route('**/api/v1/cluster/features**', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), alerting: { mode: 'c' } } })
  })
  await page.route('**/api/v1/alertengine/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() === 'POST' && path.includes('/rules')) {
      const body = route.request().postDataJSON()
      sent.push({ path, body })
      if (path.endsWith('/preview')) return route.fulfill({ json: { series: 1, events: body.kind === 'event' ? 3 : undefined, store_name: body.kind === 'event' ? '' : 's', warnings: [] } })
      return route.fulfill({ json: { results: [{ cluster_id: 'self', status: 'created', rule_id: 'r2', warnings: [] }] } })
    }
    if (path.endsWith('/status')) return route.fulfill({ json: { last_pass_at: null, rules: 1, missed_total: 0, stale: true, default_contact: false, watchdog: false } })
    if (path.endsWith('/contact-points')) return route.fulfill({ json: { items: [], secret_names: ['kubeast-slack'] } })
    if (path.endsWith('/policy')) return route.fulfill({ json: { tree: null, version: 0 } })
    if (path.endsWith('/history')) return route.fulfill({ json: { items: [], next: '' } })
    if (path.endsWith('/silences')) return route.fulfill({ json: { items: [], total: 0 } })
    return route.fulfill({ json: { items: [rule], total: 1 } })
  })
  await page.goto('/alerts?cluster=self')
}

test.describe('Alerts → engine tabs', () => {
  test('lists the rules with the engine stopped, and opens each tab', async ({ page }) => {
    await engineMode(page)
    await page.getByTestId('alert-tab-engine-rules').click()
    await expect(page.getByTestId('engine-stale')).toBeVisible()
    await expect(page.getByTestId('engine-rule-r1')).toContainText('EngineProbe')
    await page.getByTestId('alert-tab-engine-contacts').click()
    await expect(page.getByTestId('engine-contacts')).toBeVisible()
    await page.getByTestId('alert-tab-engine-policy').click()
    await expect(page.getByTestId('engine-policy-none')).toBeVisible()
    await page.getByTestId('alert-tab-engine-silences').click()
    await expect(page.getByTestId('engine-silences')).toBeVisible()
    await page.getByTestId('alert-tab-engine-history').click()
    await expect(page.getByTestId('engine-history')).toBeVisible()
  })

  test('saves a metric rule and an event rule from the rule window', async ({ page }) => {
    const sent: { path: string; body: Record<string, unknown> }[] = []
    await engineMode(page, sent)
    await page.getByTestId('alert-tab-engine-rules').click()
    await expect(page.getByTestId('engine-rules-nowhere')).toBeVisible()
    const dialog = page.getByTestId('engine-rule-editor')

    await page.getByTestId('engine-rule-new').click()
    await expect(dialog).not.toContainText('alertEngine.')
    await page.getByTestId('engine-rule-name').fill('MetricProbe')
    await page.getByTestId('engine-rule-expr').fill('vector(1)')
    await page.getByTestId('engine-rule-preview').click()
    await expect(page.getByTestId('engine-rule-preview-result')).toBeVisible()
    await page.getByTestId('engine-rule-save').click()
    await expect(dialog).toBeHidden()

    await page.getByTestId('engine-rule-new').click()
    await page.getByTestId('engine-kind-event').click()
    await expect(dialog).not.toContainText('alertEngine.')
    await page.getByTestId('engine-rule-name').fill('EventProbe')
    await page.getByTestId('engine-event-reasons').fill('BackOff')
    await page.getByTestId('engine-rule-preview').click()
    await expect(page.getByTestId('engine-rule-preview-result')).toContainText('3')
    await page.getByTestId('engine-rule-save').click()
    await expect(dialog).toBeHidden()

    const saved = sent.filter((r) => !r.path.endsWith('/preview')).map((r) => r.body)
    expect(saved).toHaveLength(2)
    expect(saved[0]).toMatchObject({ kind: 'metric', name: 'MetricProbe', expr: 'vector(1)', cluster_ids: ['self'] })
    expect(saved[1]).toMatchObject({ kind: 'event', name: 'EventProbe', event_match: { reasons: ['BackOff'], types: ['Warning'] }, window_s: 600, threshold: 1 })
  })
})
