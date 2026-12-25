import { expect, test } from '@playwright/test'

import { XRW, beat, clip, demoUser } from './clip'

// The chat on the second cluster, asked about the shop's failing pods — by a user made for the clip, so the
// conversation list holds only this one.
test('ai-chat', async ({ page, playwright, baseURL }) => {
  const c = await clip(page, 'ai-chat')
  await page.goto('/')
  const admin = await playwright.request.newContext({ baseURL, storageState: '.auth/user.json', extraHTTPHeaders: XRW })
  const sam = await demoUser(admin, 'Sam Park', 'sam@example.com', 'Write')
  try {
    await sam.signIn(page)
    await page.goto('/ai-chat?cluster=default')
    await page.waitForLoadState('networkidle')
    const input = page.getByPlaceholder(/message/i)
    await c.show()
    c.step('ask')
    await beat(page, 1000)
    await input.pressSequentially('Some pods in the shop namespace are not running. What is wrong?', { delay: 35 })
    await beat(page, 500)
    await page.getByRole('button', { name: /^send$/i }).click()
    await expect(input).toBeDisabled({ timeout: 10_000 })
    c.step('tools')
    // The tools show as they are called. The answer to a cause question comes whole at the end: that wait is cut.
    await beat(page, 14_000)
    c.hide()
    await expect(input).toBeEnabled({ timeout: 180_000 })
    await c.show()
    c.step('answer')
    await beat(page, 7000)
    await c.save()
  } finally {
    await sam.done()
    await admin.dispose()
  }
})
