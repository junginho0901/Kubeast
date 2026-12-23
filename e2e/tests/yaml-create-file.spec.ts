import { test, expect, type Page } from '@playwright/test'

// A file given to a create window (ConfigMaps) in place of typing. The text goes into the editor and nothing is sent:
// Create is never pressed, so nothing on the cluster moves. Written, not run in this wave.

const CLUSTER = 'self'

async function openCreate(page: Page) {
  await page.goto(`/configuration/configmaps?cluster=${CLUSTER}`)
  await page.getByRole('button', { name: 'Create ConfigMap', exact: true }).click()
  const dialog = page.getByTestId('yaml-create-dialog')
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  return dialog
}

test.describe('YAML create window: a file in place of typing', () => {
  test('a .yaml file chosen puts its text in the editor, names the file and creates nothing', async ({ page }) => {
    const dialog = await openCreate(page)
    const chooser = page.waitForEvent('filechooser')
    await dialog.getByTestId('yaml-create-file').click()
    await (await chooser).setFiles({ name: 'e2e-from-file.yaml', mimeType: 'text/yaml', buffer: Buffer.from('apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: e2e-from-file-never-created\n') })
    await expect(dialog.locator('.monaco-editor').first()).toContainText('e2e-from-file-never-created', { timeout: 15_000 })
    await expect(dialog.getByTestId('yaml-create-file-drop')).toContainText('e2e-from-file.yaml')
    await expect(dialog.getByTestId('yaml-create-error')).toHaveCount(0)
    await expect(dialog.getByTestId('yaml-create-made-before')).toHaveCount(0)
  })

  test('a file of another ending is refused with the reason and the editor keeps its text', async ({ page }) => {
    const dialog = await openCreate(page)
    const chooser = page.waitForEvent('filechooser')
    await dialog.getByTestId('yaml-create-file').click()
    await (await chooser).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('kind: ConfigMap\n') })
    await expect(dialog.getByTestId('yaml-create-error')).toContainText('Only .yaml, .yml and .json files are taken')
    await expect(dialog.locator('.monaco-editor').first()).not.toContainText('notes.txt')
  })
})
