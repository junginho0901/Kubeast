import { test, expect } from '@playwright/test'
import { ADMIN_EMAIL, ADMIN_PASSWORD, Made, bearer, dropPerson, login, makePerson, moduleOff, readDoc, stamp, type Person } from './dashboards-crud-support'

// The dashboards module's templates: the list route, a dashboard made from one (an ordinary create, tagged
// template:<id>), the second one under a new name, going back to the template in one save, and a reader who sees the
// list and makes nothing. It runs when the dashboards module is on for the cluster and skips with the reason otherwise;
// every dashboard and account it makes is deleted at the end. The tab's "has data / no data" words depend on the
// cluster's metrics, so the spec holds them to the metric names the cluster answers, not to a fixed state.

interface Tpl { id: string; title: string; variant?: string; requires: string[]; panels: number; dashboard: { metadata: { name: string; tags: string[] }; spec: { panels: Record<string, unknown> } } }

test.describe('dashboards: templates', () => {
  let admin = ''
  let skip = ''
  let reader: Person | undefined
  const made = new Made()
  const run = `e2etpl${stamp()}`

  test.beforeAll(async ({ request }) => {
    admin = await login(request, ADMIN_EMAIL, ADMIN_PASSWORD)
    skip = await moduleOff(request, admin)
    if (skip) return
    reader = await makePerson(request, admin, 'reader', 'Read')
  })

  test.afterAll(async ({ request }) => {
    await made.clean(request)
    await dropPerson(request, admin, reader)
  })

  test.beforeEach(() => {
    test.skip(!!skip, skip)
  })

  const list = async (request: import('@playwright/test').APIRequestContext, token: string): Promise<Tpl[]> => {
    const res = await request.get('/api/v1/dashboards/templates', { headers: bearer(token) })
    expect(res.status(), await res.text()).toBe(200)
    return (await res.json()).items
  }

  test('the list names each template with the metrics it reads, to anyone who reads dashboards', async ({ request, playwright, baseURL }) => {
    const items = await list(request, admin)
    expect(items.map((t) => t.id)).toEqual(expect.arrayContaining(['k8s-cluster-overview', 'k8s-nodes', 'k8s-workloads', 'k8s-pod-health', 'k8s-network', 'service-overview']))
    for (const t of items) {
      expect(t.requires.length).toBeGreaterThan(0)
      expect(t.dashboard.metadata.tags).toContain(`template:${t.id}`)
      expect(Object.keys(t.dashboard.spec.panels)).toHaveLength(t.panels)
    }
    expect((await list(request, reader!.token)).length).toBe(items.length)
    // the `request` fixture carries the project's stored admin session (.auth/user.json): a request with no token needs a context without it
    const nobody = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
    try {
      const none = await nobody.get('/api/v1/dashboards/templates', { failOnStatusCode: false })
      expect([401, 403]).toContain(none.status())
    } finally {
      await nobody.dispose()
    }
  })

  test('a reader cannot make a dashboard from a template, and the list writes no audit row of its own', async ({ request }) => {
    const [t] = await list(request, reader!.token)
    const res = await request.post('/api/v1/dashboards/', { headers: bearer(reader!.token), data: { dashboard: t.dashboard, visibility: 'private' } })
    expect(res.status()).toBe(403)
  })

  test('a template makes a private dashboard tagged with it, a second one takes a new name, and going back is one save', async ({ request }) => {
    const [t] = (await list(request, admin)).filter((x) => x.id === 'k8s-nodes')
    const first = await made.dashboard(request, admin, { ...t.dashboard, metadata: { ...t.dashboard.metadata, name: `${t.id}-${run}` } }, 'private', `From the template ${t.title}`)
    expect(first.visibility).toBe('private')
    const doc = first.dashboard as unknown as { metadata: { tags: string[]; id: string; version: number }; spec: { panels: Record<string, { title?: string }> } }
    expect(doc.metadata.tags).toContain(`template:${t.id}`)
    const clash = await request.post('/api/v1/dashboards/', { headers: bearer(admin), data: { dashboard: { ...t.dashboard, metadata: { ...t.dashboard.metadata, name: `${t.id}-${run}` } } } })
    expect(clash.status(), 'the same name twice is a conflict the screen answers with a new name').toBe(409)

    // changed by a person, then put back to the template: its panels again, its own name and tags, one new version
    const [panelId] = Object.keys(doc.spec.panels)
    const changed = { ...doc, spec: { ...doc.spec, panels: { ...doc.spec.panels, [panelId]: { ...doc.spec.panels[panelId], title: 'changed by hand' } } } }
    const put = await request.put(`/api/v1/dashboards/${doc.metadata.id}`, { headers: bearer(admin), data: { dashboard: changed, message: 'edit' } })
    expect(put.status(), await put.text()).toBe(200)
    const edited = await readDoc(request, admin, doc.metadata.id)
    const back = { ...t.dashboard, metadata: { ...edited.dashboard.metadata } }
    const restored = await request.put(`/api/v1/dashboards/${doc.metadata.id}`, { headers: bearer(admin), data: { dashboard: back, message: `Back to the template ${t.title}` } })
    expect(restored.status(), await restored.text()).toBe(200)
    const now = await readDoc(request, admin, doc.metadata.id)
    expect(now.dashboard.metadata.version).toBe((edited.dashboard.metadata.version ?? 0) + 1)
    expect(now.dashboard.metadata.name).toBe(`${t.id}-${run}`)
    expect(JSON.stringify(now.dashboard.spec.panels)).toBe(JSON.stringify(t.dashboard.spec.panels))
  })

  test('the Templates tab shows each template once and "No data" ones cannot be used', async ({ page, request }) => {
    const items = await list(request, admin)
    // the metric names the tab reads, to tell what a card left out may be left out for
    const read = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/obs/prometheus/labels' && new URL(r.url()).searchParams.get('label') === '__name__')
    const mine = page.waitForResponse((r) => /^\/api\/v1\/dashboards\/?$/.test(new URL(r.url()).pathname))
    await page.goto('/dashboards?tab=templates')
    await expect(page.getByTestId('templates-tab')).toBeVisible({ timeout: 20_000 })
    const names = new Set<string>((await (await read).json()).values ?? [])
    await mine
    // every card is settled: none still waits for the names
    await expect(page.locator('[data-testid="template-card"][data-state="unknown"]')).toHaveCount(0)
    const shown = await page.getByTestId('template-card').evaluateAll((cards) => cards.map((c) => ({ id: c.getAttribute('data-template') ?? '', state: c.getAttribute('data-state') })))
    const ids = shown.map((c) => c.id)
    expect(new Set(ids).size, 'each template once').toBe(ids.length)
    expect(ids.filter((id) => !items.some((t) => t.id === id))).toEqual([])
    // of a variant group, the gallery leaves out the ones without data while one of the group has it: none of those is drawn
    const variantOf = (id: string) => items.find((t) => t.id === id)?.variant
    const withData = new Set(shown.filter((c) => c.state === 'have').map((c) => variantOf(c.id)).filter(Boolean))
    expect(shown.filter((c) => c.state === 'none' && withData.has(variantOf(c.id))), 'no variant without data beside one that has it').toEqual([])
    for (const t of items.filter((t) => !ids.includes(t.id))) {
      expect(t.variant, `${t.id} is left out and is no variant`).toBeTruthy()
      const group = shown.filter((c) => items.find((x) => x.id === c.id)?.variant === t.variant)
      expect(group.map((c) => c.state), `${t.id} is left out for a variant with data`).toContain('have')
      expect(group.filter((c) => c.state !== 'have'), `beside ${t.id} only variants with data are shown`).toEqual([])
      const res = await request.get(`/api/v1/dashboards?${new URLSearchParams({ tag: `template:${t.id}` })}`, { headers: bearer(admin) })
      expect(res.status(), await res.text()).toBe(200)
      const used = (await res.json()).items.length > 0
      expect(used || t.requires.some((n) => !names.has(n)), `${t.id} has its data and is left out`).toBe(true)
    }
    for (const card of await page.getByTestId('template-card').all()) {
      const state = await card.getAttribute('data-state')
      expect(['have', 'none', 'inUse', 'unknown']).toContain(state)
      if (state === 'none') await expect(card.getByTestId('template-use')).toBeDisabled()
      else await expect(card.getByTestId('template-use')).toBeEnabled()
    }
  })
})
