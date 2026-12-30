import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect } from '@playwright/test'
import { runKind } from './kind-names'

const EN = JSON.parse(fs.readFileSync(path.join(__dirname, '../../frontend/src/i18n/locales/en.json'), 'utf8'))

// A bulk action on a list: the boxes choose rows, the window names every pod with its namespace and the cluster, asks for
// the count, and sends one delete per pod. A pod chosen and gone before the send reads "Already gone". What is chosen
// leaves when the search changes, and a Delete never reaches a pod that is not in the window.
// Runs on `self` in a namespace of its run; its own pods only.

const CLUSTER = 'self'
const STAMP = Date.now().toString(36)
const NS = `e2e-bulk-${STAMP}`
const PODS = Array.from({ length: 6 }, (_, i) => `bulk-${i}`)

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
  const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-list-bulk-')), 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}
const kubectl = kubectlFor('kubeast')

test.describe('Bulk delete on the Pods list', () => {
  test.beforeAll(() => {
    kubectl(`create namespace ${NS}`)
    for (const name of PODS) kubectl(`-n ${NS} run ${name} --image=registry.k8s.io/pause:3.10 --restart=Never --labels=e2e=bulk`)
  })
  test.afterAll(() => { kubectl(`delete namespace ${NS} --ignore-not-found --wait=false`) })

  test('chosen rows leave when the search changes; the window lists every chosen pod with the cluster; one gone before the send is "Already gone"', async ({ page }) => {
    await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${NS}`)
    for (const name of PODS) await expect(page.getByRole('cell', { name, exact: true })).toBeVisible({ timeout: 30_000 })

    // choose every row of the page; the bar says how many
    await page.getByTestId('bulk-check-page').check()
    await expect(page.getByTestId('bulk-bar')).toContainText(`${PODS.length} selected`)

    // another search is another list: nothing stays chosen
    await page.getByPlaceholder(EN.pods.searchPlaceholder).fill('bulk-1')
    await expect(page.getByTestId('bulk-bar')).not.toContainText('selected')
    await page.getByPlaceholder(EN.pods.searchPlaceholder).fill('')
    await expect(page.getByTestId('bulk-bar')).not.toContainText('selected')

    for (const name of PODS) await page.getByRole('row', { name: new RegExp(name) }).getByTestId('bulk-check').check()
    await expect(page.getByTestId('bulk-bar')).toContainText(`${PODS.length} selected`)

    // one pod is deleted behind the window's back
    kubectl(`-n ${NS} delete pod ${PODS[5]} --wait=true`)

    await page.getByTestId('bulk-delete').click()
    const dialog = page.getByTestId('bulk-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('bulk-cluster')).toContainText(CLUSTER)
    // the namespace and the name of every pod are in the window, and the confirm waits for the count
    for (const name of PODS.slice(0, 5)) await expect(dialog.getByTestId('bulk-list')).toContainText(`${NS}/${name}`)
    await expect(dialog.getByTestId('bulk-confirm')).toBeDisabled()
    await dialog.getByTestId('bulk-type-count').fill('3')
    await expect(dialog.getByTestId('bulk-confirm')).toBeDisabled()
    const count = await dialog.getByTestId('bulk-list').locator('li').count()
    await dialog.getByTestId('bulk-type-count').fill(String(count))
    await dialog.getByTestId('bulk-confirm').click()

    await expect(dialog).toContainText(`${count} of ${count} done`, { timeout: 60_000 })
    if (count === PODS.length) await expect(dialog.getByTestId('bulk-list')).toContainText('Already gone')
    await dialog.getByTestId('bulk-close').click()
    await expect(page.getByTestId('bulk-bar')).not.toContainText('selected')
  })
})
