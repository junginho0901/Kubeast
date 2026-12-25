import { expect, test } from '@playwright/test'

import { XRW, beat, clip, demoUser } from './clip'
import { createDashboard } from './dashboards'

// A graph asked for in AI Chat, saved as a panel of an existing dashboard, then the dashboard with it. The chat and the
// dashboard belong to a user made for the clip. One model question. The wait for the answer is cut.

/** The site's step list for this clip (site/index.html holds the shown copy). */
export const stepText = {
  ask: { en: 'Ask for a graph', ko: '그래프로 묻습니다' },
  save: { en: 'Save it as a panel', ko: '패널로 저장합니다' },
  panel: { en: 'It stays on the dashboard', ko: '대시보드에 남습니다' },
}

const TITLE = 'Shop checks'

test('chat-to-panel', async ({ page, playwright, baseURL }) => {
  test.setTimeout(600_000)
  const c = await clip(page, 'chat-to-panel')
  await page.goto('/')
  const admin = await playwright.request.newContext({ baseURL, storageState: '.auth/user.json', extraHTTPHeaders: XRW })
  const sam = await demoUser(admin, 'Sam Park', 'sam@example.com', 'Write')
  let id = ''
  try {
    await sam.signIn(page)
    // as sam, so the dashboard is his and the only one the save window lists
    id = await createDashboard(page.request, {
      apiVersion: 'kubeast.io/dashboards/v1alpha1',
      kind: 'Dashboard',
      metadata: { name: 'shop-checks', title: TITLE, scope: { cluster: 'default' } },
      // a dashboard holds at least one panel, so this one starts with a graph of the shop's CPU
      spec: {
        time: { from: 'now-1h', to: 'now' },
        panels: {
          cpu: {
            kind: 'timeseries',
            title: 'CPU used by pod',
            queries: [{ refId: 'A', store: 'prometheus', expr: 'sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="shop", container!=""}[5m]))', legend: '{{pod}}' }],
          },
        },
        layout: { items: [{ panel: 'cpu', x: 0, y: 0, w: 24, h: 8 }] },
      },
    })
    await page.goto('/ai-chat?cluster=default')
    await page.waitForLoadState('networkidle')
    const input = page.getByPlaceholder(/message/i)
    await c.show()
    c.step('ask')
    await beat(page, 1000)
    await input.pressSequentially('Graph the restarts of checkout-api over the last hour', { delay: 35 })
    await beat(page, 500)
    await page.getByRole('button', { name: /^send$/i }).click()
    await expect(input).toBeDisabled({ timeout: 10_000 })
    await beat(page, 1200)
    c.hide()
    await expect(input).toBeEnabled({ timeout: 300_000 })
    const save = page.getByTestId('chat-chart-save-panel').first()
    await expect(save).toBeVisible({ timeout: 20_000 })
    await save.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await c.show()
    await beat(page, 3500)

    c.step('save')
    await save.click()
    await expect(page.getByTestId('chat-panel-dialog')).toBeVisible()
    await beat(page, 1200)
    await page.getByTestId('chat-panel-target').filter({ hasText: TITLE }).click()
    await beat(page, 800)
    await page.getByTestId('chat-panel-save').click()
    await expect(page.getByTestId('chat-panel-done')).toBeVisible({ timeout: 20_000 })
    await beat(page, 1500)

    c.step('panel')
    await page.getByTestId('chat-panel-open').click()
    await expect(page.getByTestId('dashboard-panel')).toHaveCount(2, { timeout: 30_000 })
    await page.waitForLoadState('networkidle')
    await beat(page, 4500)
    await c.save()
  } finally {
    // page.request holds sam's session from the sign-in on, and id is set only after it
    if (id) await page.request.delete(`/api/v1/dashboards/${id}`, { headers: XRW })
    await sam.done()
    await admin.dispose()
  }
})
