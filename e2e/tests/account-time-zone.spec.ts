import { test, expect } from '@playwright/test'

// The Account page's time zone section: a region name is taken only when it is a known zone, is shown as the current one, stays after a
// reload (kept in this browser) and Browser time puts it back. The page is the app's own, nothing is read or written on a cluster.
// Written, not run in this wave.

test('a typed region is kept in this browser, a name that is no zone is not taken, and Browser time clears it', async ({ page }) => {
  await page.goto('/account?cluster=self')
  const section = page.getByTestId('account-time-zone')
  await expect(section).toBeVisible({ timeout: 30_000 })

  await section.getByTestId('time-zone-input').fill('Not/AZone')
  await expect(section.getByTestId('time-zone-save')).toBeDisabled()

  await section.getByTestId('time-zone-input').fill('Asia/Seoul')
  await expect(section.getByTestId('time-zone-save')).toBeEnabled()
  await section.getByTestId('time-zone-save').click()
  await expect(section.getByTestId('time-zone-current')).toHaveText('Asia/Seoul')

  await page.reload()
  await expect(page.getByTestId('time-zone-current')).toHaveText('Asia/Seoul', { timeout: 30_000 })

  await page.getByTestId('time-zone-browser').click()
  await expect(page.getByTestId('time-zone-browser')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('time-zone-current')).toHaveCount(0)
})
