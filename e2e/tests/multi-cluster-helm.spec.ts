import { test, expect, type Page } from '@playwright/test'

// Helm releases must follow the selected cluster. The release list is fed by an
// SSE watch that was pinned to cluster 'default' in the frontend, so switching
// clusters left the previous cluster's releases on screen (and clicking one
// 404'd, since it doesn't exist on the new cluster). The watch + list query are
// now keyed to the current cluster.
//
// The test needs two registered clusters whose releases differ; a release only one of them has comes from the API.

async function releaseNames(page: Page, cluster: string): Promise<string[] | null> {
  const res = await page.request.get(`/api/v1/cluster/helm/releases?cluster=${cluster}`)
  if (!res.ok()) return null
  const body = await res.json()
  const items = Array.isArray(body) ? body : body.items ?? []
  return items.map((r: { name: string }) => r.name)
}

// a row of the release table, not the page text: the name "kubeast" is also in the page's header
async function pageMentions(page: Page, text: string): Promise<boolean> {
  return (await page.locator('tbody tr').getByRole('cell', { name: text, exact: true }).count()) > 0
}

test.describe('multi-cluster helm releases', () => {
  test('the release list follows the selected cluster', async ({ page }) => {
    await page.goto('/')
    await page.waitForLoadState('domcontentloaded')
    const clusters = ['default', 'self']
    const names = await Promise.all(clusters.map((c) => releaseNames(page, c)))
    expect(names.every((n) => n !== null), 'the release lists of clusters default and self were both read').toBe(true)
    // A release name only one of the two clusters has is the marker: the cluster that has it is the one shown first, the other the one switched to.
    const [a, b] = names as string[][]
    const onlyA = a.find((n) => !b.includes(n))
    const onlyB = b.find((n) => !a.includes(n))
    const found = onlyA ?? onlyB
    expect(found, `the two clusters hold the same releases (${a.length}/${b.length}), so nothing tells which cluster a list is of`).toBeTruthy()
    const marker: string = found!
    const shownFirst = onlyA !== undefined ? clusters[0] : clusters[1]
    const switchedTo = onlyA !== undefined ? clusters[1] : clusters[0]
    const otherNames = onlyA !== undefined ? b : a

    // The helm page holds a long-lived SSE stream, so it never reaches
    // 'networkidle' — wait for the DOM only.
    await page.goto(`/helm/releases?cluster=${shownFirst}`)
    await page.waitForLoadState('domcontentloaded')
    await expect.poll(() => pageMentions(page, marker), { timeout: 20000 }).toBe(true)

    // switch to the other cluster → the prior cluster's release must clear, and a release of the cluster switched to must show
    await page.getByTestId('cluster-picker').click()
    await page.getByTestId(`cluster-option-${switchedTo}`).click()
    const firstNames = onlyA !== undefined ? a : b
    const own = otherNames.find((n) => !firstNames.includes(n))
    if (own) await expect.poll(() => pageMentions(page, own), { timeout: 20000 }).toBe(true)
    await expect.poll(() => pageMentions(page, marker), { timeout: 20000 }).toBe(false)
  })
})
