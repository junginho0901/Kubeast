import { test, expect } from '@playwright/test'

// A cluster's color and label (Admin > Clusters > Edit): set, seen in the picker and as a band, then cleared.
// Written, not run in this wave. It changes the label of the `self` cluster and puts it back.

const LABEL = 'E2E MARK'

test('set a color and label, see them beside the name, clear them', async ({ page }) => {
  await page.goto('/admin/clusters?cluster=self')
  await page.getByTestId('edit-cluster-self').click()
  await page.getByTestId('edit-mark-color-amber').check()
  // a color alone is not saved: the label is required
  await page.getByTestId('edit-mark-label').fill('')
  await expect(page.getByTestId('edit-mark-problem')).toBeVisible()
  await expect(page.getByTestId('edit-submit')).toBeDisabled()
  await page.getByTestId('edit-mark-label').fill(LABEL)
  await page.getByTestId('edit-submit').click()
  await page.reload()
  await expect(page.getByTestId('cluster-picker').getByTestId('cluster-mark')).toContainText(LABEL)
  await expect(page.getByTestId('cluster-band')).toHaveAttribute('data-color', 'amber')

  await page.getByTestId('edit-cluster-self').click()
  await page.getByTestId('edit-mark-color-none').check()
  await page.getByTestId('edit-submit').click()
  await page.reload()
  await expect(page.getByTestId('cluster-mark')).toHaveCount(0)
  await expect(page.getByTestId('cluster-band')).toHaveCount(0)
})
