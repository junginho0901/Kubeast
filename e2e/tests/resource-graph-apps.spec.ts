import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test, expect, type Page } from '@playwright/test'
import { runKind } from './kind-names'

// Resource Graph grouped by application: from an Argo CD tracking annotation, from Helm's annotations, from the
// app.kubernetes.io/ labels, and none, with no Argo CD and no Helm release in the cluster. An older link grouped by
// instance keeps a Deployment's ReplicaSet in its box.

const NS = 'e2e-rg-apps'
const NODES = '.react-flow__node'
const BOXES = `${NODES}[data-id^="group-"]`
const GRAPH = `/cluster/resource-graph?cluster=self&namespace=${NS}&kinds=Deployment,ReplicaSet,Pod`

function kubectlFor(kindName: string) {
  const kubeconfig = execSync(`kind get kubeconfig --name ${runKind(kindName)}`, { encoding: 'utf8' })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-rg-apps-'))
  const kcPath = path.join(dir, 'kubeconfig')
  fs.writeFileSync(kcPath, kubeconfig, { mode: 0o600 })
  return {
    run: (args: string) => execSync(`kubectl --kubeconfig ${kcPath} ${args}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim(),
    apply: (yaml: string) => {
      const file = path.join(dir, 'fixtures.yaml')
      fs.writeFileSync(file, yaml)
      execSync(`kubectl --kubeconfig ${kcPath} apply -f ${file}`, { stdio: 'pipe' })
    },
  }
}
const k = kubectlFor('kubeast')

const deployment = (name: string, replicas: number, meta = '') => `
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${name}
  namespace: ${NS}${meta}
spec:
  replicas: ${replicas}
  selector: { matchLabels: { app: ${name} } }
  template:
    metadata: { labels: { app: ${name} } }
    spec:
      automountServiceAccountToken: false
      containers: [{ name: app, image: registry.k8s.io/pause:3.10 }]
`

const NAMES = ['argo-web', 'helm-web', 'parts-web', 'inst-web', 'plain-web']
const FIXTURES = `
apiVersion: v1
kind: Namespace
metadata: { name: ${NS} }
${deployment('argo-web', 1, `\n  annotations: { argocd.argoproj.io/tracking-id: "e2e-shop:apps/Deployment:${NS}/argo-web" }`)}
${deployment('helm-web', 2, `\n  annotations: { meta.helm.sh/release-name: e2e-release, meta.helm.sh/release-namespace: ${NS} }`)}
${deployment('parts-web', 3, '\n  labels: { app.kubernetes.io/part-of: e2e-parts }')}
${deployment('inst-web', 4, '\n  labels: { app.kubernetes.io/instance: e2e-inst }')}
${deployment('plain-web', 5)}
`

// Each box holds one Deployment, its ReplicaSet and its pods, and no two hold the same number.
async function expectBoxes(page: Page, boxes: [title: string, count: number][]) {
  for (const [title, count] of boxes) {
    const box = page.locator(BOXES).filter({ hasText: title })
    await expect(box).toHaveCount(1, { timeout: 30000 })
    await expect(box).toContainText(`(${count})`)
  }
}
const APPS: [string, number][] = [['Application: e2e-shop', 3], ['Application: e2e-release', 4], ['Application: e2e-parts', 5], ['Application: e2e-inst', 6], ['No application', 7]]

test.describe('Resource Graph — grouped by application', () => {
  test.beforeAll(() => {
    test.setTimeout(180_000)
    k.apply(FIXTURES)
    for (const name of NAMES) k.run(`-n ${NS} rollout status deployment/${name} --timeout=120s`)
  })

  test.afterAll(() => {
    k.run(`delete namespace ${NS} --ignore-not-found --wait=false`)
  })

  test('boxes by application from each mark, the same with every pod a box and after a reload', async ({ page }) => {
    await page.goto(`${GRAPH}&group=app`)
    await expectBoxes(page, APPS)
    // the boxes before stay while this is read: wait for the answer itself
    const expanded = page.waitForResponse((r) => {
      const url = new URL(r.url())
      return url.pathname.endsWith('/resource-graph') && url.searchParams.get('group_by') === 'app' && !url.searchParams.has('group_pods')
    })
    await page.getByRole('button', { name: /^(Expand all|모두 펼치기)$/ }).click()
    expect(Object.keys((await (await expanded).json()).group_names)).not.toEqual([])
    await expectBoxes(page, APPS)
    await page.reload()
    await expectBoxes(page, APPS)
  })

  test('an older link grouped by instance opens, with the ReplicaSet in its Deployment’s box', async ({ page }) => {
    await page.goto(`${GRAPH}&group=instance`)
    await expectBoxes(page, [['instance: e2e-inst', 6]])
    await expect(page.getByTestId('graph-group-by')).toContainText('instance')
  })
})
