import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect } from '@playwright/test'
import { runKind } from './kind-names'

// The cluster's own answers for two screens that otherwise are tried with answers made in the browser
// (console-new-screens.spec.ts: YAML Preview changes, drawer-diagnosis.spec.ts: What is wrong). A namespace of this run
// holds one ConfigMap and one Pod whose image name cannot be pulled; the namespace is deleted after. The preview is never
// applied. Needs the kind cluster `kubeast` (kubectl). Written, not run in this wave.

const CLUSTER = 'self'
const NS = `e2e-real-${Date.now().toString(36)}`
const CM = 'e2e-preview'
const BAD_IMAGE = 'registry.invalid/e2e/not-there:1'

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
  const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-real-preview-')), 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}
const kubectl = kubectlFor('kubeast')

test.describe('the cluster\'s own answers', () => {
  test.beforeAll(() => {
    kubectl(`create namespace ${NS}`)
    kubectl(`-n ${NS} create configmap ${CM} --from-literal=k=v`)
    kubectl(`-n ${NS} run bad-image --image=${BAD_IMAGE} --restart=Never`)
  })
  test.afterAll(() => { kubectl(`delete namespace ${NS} --ignore-not-found --wait=false`) })

  test('YAML Preview changes: the cluster\'s dry run draws the line that changes, and the ConfigMap is not changed', async ({ page }) => {
    await page.goto(`/cluster/configmaps?cluster=${CLUSTER}&namespace=${NS}&detail=ConfigMap/${NS}/${CM}`)
    await page.getByRole('button', { name: 'YAML', exact: true }).click()
    // the YAML opens read only: Edit turns the editor on
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const editor = page.locator('.monaco-editor').first()
    await editor.click()
    const mac = await page.evaluate(() => navigator.userAgent.includes('Macintosh'))
    await page.keyboard.press(mac ? 'Meta+A' : 'Control+A')
    await page.keyboard.press('Delete')
    await page.keyboard.insertText(`apiVersion: v1\nkind: ConfigMap\nmetadata: {name: ${CM}, namespace: ${NS}}\ndata: {k: changed-in-preview}\n`)
    await page.getByTestId('yaml-preview-open').click()
    const diff = page.getByTestId('yaml-preview-diff')
    await expect(diff).toContainText('changed-in-preview', { timeout: 30_000 })
    await expect(diff).toContainText('k: v')
    await expect(page.getByTestId('yaml-preview-apply')).toBeEnabled()
    expect(kubectl(`-n ${NS} get configmap ${CM} -o jsonpath={.data.k}`), 'a preview writes nothing').toBe('v')
  })

  test('What is wrong: a Pod whose image cannot be pulled names the image in the cluster\'s words', async ({ page }) => {
    await page.goto(`/cluster/pods?cluster=${CLUSTER}&namespace=${NS}&detail=${encodeURIComponent(`Pod/${NS}/bad-image`)}`)
    const drawer = page.locator('[data-testid="resource-drawer"]').last()
    const line = drawer.getByTestId('diagnosis-image')
    await expect(line).toBeVisible({ timeout: 120_000 })
    await expect(line).toContainText(BAD_IMAGE)
    await expect(line).toContainText(/ErrImagePull|ImagePullBackOff/)
  })
})
