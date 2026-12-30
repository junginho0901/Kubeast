import { expect, test } from '@playwright/test'

import { beat, clip } from './clip'

// The cluster as a 3D map: turn it, press the shop's failing pod and open its details. Run with the shop up.
test('infra-map', async ({ page }) => {
  const c = await clip(page, 'infra-map')
  await page.goto('/infra-map?cluster=default')
  const canvas = page.getByTestId('infra-map-canvas')
  await expect(canvas).toBeVisible({ timeout: 30_000 })
  const pod = page.locator('[data-testid="infra-map-problems"] button').filter({ hasText: 'Pod ·' }).filter({ hasText: 'checkout-api' }).first()
  await expect(pod).toBeVisible({ timeout: 30_000 })
  await c.show()
  c.step('map')
  await beat(page, 2000)

  c.step('turn')
  const box = (await canvas.boundingBox())!
  const x = box.x + box.width * 0.6
  const y = box.y + box.height * 0.75
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - box.width * 0.22, y, { steps: 45 })
  await page.mouse.move(x + box.width * 0.08, y, { steps: 60 })
  await page.mouse.up()
  await beat(page, 1000)

  c.step('pod')
  await pod.click()
  await beat(page, 3000)

  c.step('details')
  await page.getByTestId('infra-map-selected').getByRole('button', { name: 'Details', exact: true }).click()
  await expect(page.locator('[data-testid="resource-drawer"]').last()).toBeVisible()
  await beat(page, 3500)
  await c.save()
})
