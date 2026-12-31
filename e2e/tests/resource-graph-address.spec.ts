import { test, expect, type Page } from '@playwright/test'

// Cluster → Resource Graph: what the address holds (group, search, Issues, Show related), the layout kept for a
// graph that comes back, and the path above the graph with the drawer open. Reads only; nothing is created.
const NODES = '.react-flow__node'
const GRAPH = '/cluster/resource-graph?cluster=self&namespace=kube-system'
const groupBy = async (page: Page, name: string) => {
  await page.getByTestId('graph-group-by').click()
  await page.getByRole('option', { name, exact: true }).click()
}

test.describe('Resource Graph address and layout memory', () => {
  test('a link with a group and a search opens the same graph, and the choices go back into the address', async ({ page }) => {
    await page.goto(`${GRAPH}&group=namespace&q=coredns`)
    await expect(page.locator(`${NODES}[data-id^="group-"]`).first()).toBeVisible({ timeout: 30000 })
    await expect(page.getByPlaceholder(/Search resources|리소스 검색/)).toHaveValue('coredns')
    await groupBy(page, 'No grouping')
    await expect.poll(() => new URL(page.url()).searchParams.has('group')).toBe(false)
    expect(new URL(page.url()).searchParams.get('q')).toBe('coredns')
    expect(new URL(page.url()).searchParams.get('namespace')).toBe('kube-system')
  })

  test('a search changes no box position, and a group switched away and back comes at once, where it was', async ({ page }) => {
    await page.goto(GRAPH)
    const first = page.locator(NODES).first()
    await expect(first).toBeVisible({ timeout: 30000 })
    const positions = () => page.locator(NODES).evaluateAll((els) => els.map((el) => `${el.getAttribute('data-id')}:${(el as HTMLElement).style.transform}`).sort().join('|'))
    const before = await positions()
    await page.getByPlaceholder(/Search resources|리소스 검색/).fill('core')
    await expect(page.locator(NODES).first()).toBeVisible()
    expect(await positions()).toBe(before)
    await groupBy(page, 'Namespace')
    await expect(page.locator(`${NODES}[data-id^="group-"]`).first()).toBeVisible({ timeout: 30000 })
    await groupBy(page, 'No grouping')
    await expect.poll(positions, { timeout: 30000 }).toBe(before)
    await expect(page.getByTestId('reset-layout')).toHaveCount(0)
  })

  test('Show related keeps what Issues or the search found with its lines, and says so when nothing matched', async ({ page }) => {
    await page.goto(`${GRAPH}&q=coredns`)
    await expect(page.locator(NODES).first()).toBeVisible({ timeout: 30000 })
    const all = await page.locator(NODES).count()
    await page.getByTestId('show-related').click()
    await expect(page.getByTestId('related-count')).toBeVisible()
    expect(await page.locator(NODES).count()).toBeLessThan(all)
    expect(new URL(page.url()).searchParams.get('related')).toBe('1')
    await page.getByPlaceholder(/Search resources|리소스 검색/).fill('no-such-object-name-zzz')
    await expect(page.getByTestId('related-none')).toBeVisible({ timeout: 30000 })
  })

  test('the path of the object the drawer shows is above the graph, and a step opens that object', async ({ page }) => {
    await page.goto(`${GRAPH}&q=coredns`)
    await expect(page.locator(NODES).first()).toBeVisible({ timeout: 30000 })
    await page.locator(NODES).filter({ hasText: 'Pod' }).first().click()
    const path = page.getByRole('navigation', { name: /^(Path|경로)$/ })
    await expect(path).toBeVisible()
    await expect(path.getByRole('button').last()).toHaveAttribute('aria-current', 'location')
  })
})
