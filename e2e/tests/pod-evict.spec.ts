import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect } from '@playwright/test'
import { runKind } from './kind-names'

// Evict keeps to PodDisruptionBudgets (F of the console wave): a budget that does not allow it now leaves the window open
// with the API server's reason and Try again, nothing is deleted by itself, and once the budget is gone Try again evicts.
// A bare pod (no controller) is told as one that nothing will create again. Runs on `self` in a namespace of its run.

const CLUSTER = 'self'
const NS = `e2e-evict-${Date.now().toString(36)}`

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
  const kcPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-pod-evict-')), 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}
const kubectl = kubectlFor('kubeast')
const gone = (what: string) => () => {
  try { kubectl(`-n ${NS} get ${what} -o name`); return false } catch { return true }
}

test.describe('Evict a pod', () => {
  test.beforeAll(() => {
    kubectl(`create namespace ${NS}`)
    kubectl(`-n ${NS} run e2e-evict-a --image=registry.k8s.io/pause:3.9 --labels=app=e2e-evict`)
    kubectl(`-n ${NS} wait --for=condition=Ready pod/e2e-evict-a --timeout=120s`)
    kubectl(`-n ${NS} create poddisruptionbudget e2e-evict-pdb --selector=app=e2e-evict --min-available=1`)
  })
  test.afterAll(() => { kubectl(`delete namespace ${NS} --ignore-not-found --wait=false`) })

  test('a budget refuses: the window stays with the reason, the pod stays, and Try again evicts once the budget is gone', async ({ page }) => {
    await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${NS}&detail=${encodeURIComponent(`Pod/${NS}/e2e-evict-a`)}`)
    await page.getByRole('button', { name: 'Delete Pod', exact: true }).click()
    const dialog = page.getByTestId('delete-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('pod-no-controller')).toHaveText('Nothing will create this pod again.')
    await expect(dialog.getByTestId('pod-mode-force')).toHaveCount(0)

    await dialog.getByTestId('pod-mode-evict').check()
    await dialog.getByTestId('delete-dialog-confirm').click()
    const blocked = dialog.getByTestId('pod-pdb-blocked')
    await expect(blocked).toContainText('Not evicted: a PodDisruptionBudget does not allow it now.')
    await expect(blocked).toContainText('e2e-evict-pdb')
    await expect(dialog).toBeVisible()
    expect(kubectl(`-n ${NS} get pod e2e-evict-a -o name`)).toBe('pod/e2e-evict-a')

    // Delete is a choice of its own, and says it does not check budgets
    await dialog.getByTestId('pod-mode-delete').check()
    await expect(dialog.getByTestId('pod-delete-skips-pdb')).toHaveText('Delete does not check PodDisruptionBudgets.')
    await dialog.getByTestId('pod-mode-evict').check()

    kubectl(`-n ${NS} delete poddisruptionbudget e2e-evict-pdb`)
    await dialog.getByTestId('pod-evict-retry').click()
    await expect.poll(gone('pod/e2e-evict-a'), { timeout: 30_000 }).toBe(true)
  })
})
