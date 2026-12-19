import { expect, type Page, type Route } from '@playwright/test'

// Stand-ins the screen specs of the 0.8.4 switches share (network-path-screen, timeline-diff-screens, issues-topic-kind,
// team-sync-members): the chart's features answer patched in the browser, so a screen is drawn as an install with the
// switch on or off would draw it, and the floating chat's question stopped in the browser (no session, no model).

// /cluster/features as the install answers it with `patch` laid over it; delayMs holds the answer back
export async function patchFeatures(page: Page, patch: Record<string, unknown>, delayMs = 0): Promise<void> {
  await page.route((u) => u.pathname === '/api/v1/cluster/features', async (route: Route) => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { ...body, ...patch } })
  })
}

// the address changed in the page, as a link changes it (page.goto would load the app again)
export async function navigate(page: Page, to: string): Promise<void> {
  await page.evaluate((next) => {
    window.history.pushState({}, '', next)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, to)
}

// records whether the NotFound page was ever in the document, from the first paint on (read with sawNotFound)
export async function watchNotFound(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __sawNotFound: boolean }
    w.__sawNotFound = false
    const look = () => { if (document.querySelector('[data-testid="not-found"]')) w.__sawNotFound = true }
    new MutationObserver(look).observe(document, { childList: true, subtree: true })
  })
}
export const sawNotFound = (page: Page): Promise<boolean> => page.evaluate(() => (window as unknown as { __sawNotFound: boolean }).__sawNotFound)

type Layer = { source: string; summary: string; data?: Record<string, unknown> }
export type Sent = { path: string; base?: Layer | null; overlays: Layer[] }

export async function captureFloating(page: Page): Promise<Sent[]> {
  const sent: Sent[] = []
  let created = 0
  await page.route(/\/api\/v1\/sessions(\?|$)/, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ json: { id: `e2e-screen-${++created}`, title: 'New Chat', created_at: '', updated_at: '', message_count: 0 } })
      : route.fallback(),
  )
  await page.route(/\/api\/v1\/sessions\/(e2e-screen-\d+)(\?|$)/, (route) =>
    route.fulfill({ json: { id: 'e2e-screen', title: 'New Chat', created_at: '', updated_at: '', messages: [] } }),
  )
  await page.route(/\/api\/v1\/ai\/sessions\/(e2e-screen-\d+)\/floating-chat/, (route) => {
    sent.push(route.request().postDataJSON().page_context)
    return route.fulfill({ contentType: 'text/event-stream', body: 'data: {"content":"ok"}\n\ndata: [DONE]\n\n' })
  })
  return sent
}

// asks the floating chat one question and returns the screen data it sent
export async function askChat(page: Page, sent: Sent[]): Promise<Sent> {
  if ((await page.getByTestId('floating-chat-panel').count()) === 0) await page.getByTestId('floating-chat-toggle').click()
  const input = page.getByTestId('floating-chat-input')
  await expect(input).toBeVisible()
  const before = sent.length
  await input.fill('what is on this screen?')
  await input.press('Enter')
  await expect.poll(() => sent.length).toBe(before + 1)
  await expect(page.getByTestId('floating-chat-panel').getByRole('button', { name: 'Send' })).toBeVisible()
  return sent[sent.length - 1]
}
