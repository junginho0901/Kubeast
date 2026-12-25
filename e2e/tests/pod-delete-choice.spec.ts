import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect } from '@playwright/test'
import { runKind } from './kind-names'

// The pod removal window beside pod-evict.spec.ts (which holds the budget refusal): a pod a controller keeps says nothing about "nothing
// will create it again" and an eviction replaces it; Force delete is offered only for a pod already Terminating and sends force=true. Runs on
// `self` in a namespace of its run, its own pods only; the finalizer that keeps the second pod Terminating is taken off at the end.
// Written, not run in this wave.

const CLUSTER = 'self'
const NS = `e2e-podchoice-${Date.now().toString(36)}`

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-pod-choice-'))
  const kcPath = path.join(dir, 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return (args: string, input?: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim()
}
const kubectl = kubectlFor('kubeast')

test.describe('Pod removal choice', () => {
  test.beforeAll(() => {
    kubectl(`create namespace ${NS}`)
    kubectl(`-n ${NS} create deployment kept --image=registry.k8s.io/pause:3.9 --replicas=1`)
    kubectl(`-n ${NS} rollout status deployment/kept --timeout=120s`)
    kubectl('apply -f -', `apiVersion: v1
kind: Pod
metadata: {name: stuck, namespace: ${NS}, finalizers: ["e2e/hold"]}
spec: {terminationGracePeriodSeconds: 1, containers: [{name: c, image: "registry.k8s.io/pause:3.9"}]}
`)
    kubectl(`-n ${NS} wait --for=condition=Ready pod/stuck --timeout=120s`)
  })
  test.afterAll(() => {
    try { kubectl(`-n ${NS} patch pod stuck --type=merge -p '{"metadata":{"finalizers":null}}'`) } catch { /* already gone */ }
    kubectl(`delete namespace ${NS} --ignore-not-found --wait=false`)
  })

  test('a pod a Deployment keeps: no "nothing will create it" line, no Force delete, and an eviction is replaced by a new pod', async ({ page }) => {
    const first = kubectl(`-n ${NS} get pods -l app=kept -o jsonpath={.items[0].metadata.name}`)
    await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${NS}&detail=${encodeURIComponent(`Pod/${NS}/${first}`)}`)
    await page.getByRole('button', { name: 'Delete Pod', exact: true }).click()
    const dialog = page.getByTestId('delete-dialog')
    await expect(dialog.getByTestId('pod-delete-choice')).toBeVisible({ timeout: 30_000 })
    await expect(dialog.getByTestId('pod-no-controller')).toHaveCount(0)
    await expect(dialog.getByTestId('pod-mode-force')).toHaveCount(0)
    await dialog.getByTestId('pod-mode-evict').check()
    await dialog.getByTestId('delete-dialog-confirm').click()
    await expect(dialog).toHaveCount(0, { timeout: 30_000 })
    await expect.poll(() => kubectl(`-n ${NS} get pods -l app=kept -o jsonpath={.items[*].metadata.name}`), { timeout: 60_000 }).not.toContain(first)
  })

  test('a Terminating pod offers Force delete, warns, and sends force=true', async ({ page }) => {
    kubectl(`-n ${NS} delete pod stuck --wait=false`)
    await page.goto(`/workloads/pods?cluster=${CLUSTER}&namespace=${NS}&detail=${encodeURIComponent(`Pod/${NS}/stuck`)}`)
    await page.getByRole('button', { name: 'Delete Pod', exact: true }).click()
    const dialog = page.getByTestId('delete-dialog')
    await expect(dialog.getByTestId('pod-mode-force')).toBeVisible({ timeout: 30_000 })
    await dialog.getByTestId('pod-mode-force').check()
    await expect(dialog).toContainText('The API server forgets this pod at once')
    // Force delete asks for the pod's name typed, as removing a system object does
    await dialog.getByTestId('type-to-confirm').fill('stuck')
    const sent = page.waitForRequest((r) => r.method() === 'DELETE' && r.url().includes(`/pods/stuck`) && new URL(r.url()).searchParams.get('force') === 'true')
    await dialog.getByTestId('delete-dialog-confirm').click()
    await sent
  })
})
