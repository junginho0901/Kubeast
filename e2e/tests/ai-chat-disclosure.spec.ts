import { test, expect, type Locator, type Page } from '@playwright/test'
import { kitOn } from './kit-flag'

// AI chat: a tool call's <details> opens and closes with the sidebar groups' height transition (the closed body is
// zero high and inert), and the action row (usage, Copy) sits under the answer: closed while the answer comes, opened
// with the same transition when it ends, its contents fading in after. The disclosure test stores a conversation
// through the session API, so it needs no model; the streaming test needs the dev default model.

const XRW = { 'X-Requested-With': 'XMLHttpRequest' }
const ASSISTANT = '[data-testid="chat-message"][data-message-role="assistant"]'
const TOOL_MESSAGE = [
  '<details><summary>🔧 k8s_get_resources</summary>',
  '',
  '<details><summary><strong>📋 Arguments</strong></summary>',
  '',
  '```json',
  '{"resource_type": "pods", "namespace": "default"}',
  '```',
  '</details>',
  '',
  '<details><summary><strong>📊 Results</strong></summary>',
  '',
  '```',
  'NAME READY STATUS',
  'web-1 1/1 Running',
  '```',
  '</details>',
  '</details>',
  '',
  'There is one pod, **web-1**, and it is running.',
].join('\n')

async function bodyHeight(body: Locator): Promise<number> {
  return body.evaluate((el) => el.getBoundingClientRect().height)
}

async function openSession(page: Page, title: string) {
  await page.goto('/ai-chat?cluster=self')
  await page.waitForLoadState('networkidle')
  await page.getByText(title, { exact: true }).first().click()
}

test.describe('AI chat — tool disclosure and the action row', () => {
  test('a tool call opens and closes with the height transition; the Copy row is under the answer', async ({ page }) => {
    const title = `e2e-disclosure-${Date.now().toString(36)}`
    // chat sessions belong to a cluster
    const created = await page.request.post('/api/v1/sessions?cluster=self', { headers: XRW, data: { title } })
    expect(created.ok(), `create session: ${created.status()}`).toBeTruthy()
    const sessionId = withUndo((await created.json()).id as string, (i) => page.request.delete(`/api/v1/sessions/${i}?cluster=self`, { headers: XRW, failOnStatusCode: false }))
    try {
      const saved = await page.request.post(`/api/v1/sessions/${sessionId}/messages?cluster=self`, {
        headers: XRW,
        data: { messages: [{ role: 'user', content: 'list the pods\nin default' }, { role: 'assistant', content: TOOL_MESSAGE }] },
      })
      expect(saved.ok(), `save messages: ${saved.status()}`).toBeTruthy()
      await openSession(page, title)

      // the question keeps its Shift+Enter line break (shown as typed, not as markdown)
      await expect(page.getByTestId('user-message-text').last()).toHaveText('list the pods\nin default', { useInnerText: true })

      const bubble = page.locator(ASSISTANT).last()
      const tool = bubble.getByRole('button', { name: /🔧 k8s_get_resources/ })
      const toolBody = bubble.getByTestId('md-details-body').first()
      await expect(tool).toHaveAttribute('aria-expanded', 'false')
      expect(await bodyHeight(toolBody)).toBe(0)
      expect(await toolBody.evaluate((el) => (el as HTMLElement).inert)).toBe(true)
      const style = await toolBody.evaluate((el) => {
        const cs = getComputedStyle(el)
        return { property: cs.transitionProperty, duration: cs.transitionDuration }
      })
      expect(style.property).toContain('grid-template-rows')
      expect(style.duration.split(',')[0].trim()).toBe('0.2s')

      await tool.click()
      await expect(tool).toHaveAttribute('aria-expanded', 'true')
      await expect.poll(() => bodyHeight(toolBody)).toBeGreaterThan(40)
      expect(await toolBody.evaluate((el) => (el as HTMLElement).inert)).toBe(false)

      // the nested Arguments block opens the same way
      const args = bubble.getByRole('button', { name: /📋 Arguments/ })
      await args.click()
      await expect(args).toHaveAttribute('aria-expanded', 'true')
      await expect(bubble.getByText('"resource_type": "pods"', { exact: false })).toBeVisible()

      await tool.click()
      await expect(tool).toHaveAttribute('aria-expanded', 'false')
      await expect.poll(() => bodyHeight(toolBody)).toBe(0)

      // the action row is the bubble's last block, under the answer text, with the Copy button in it
      const actions = bubble.getByTestId('message-actions')
      const answer = bubble.getByText('There is one pod', { exact: false })
      const [actionsBox, answerBox] = [await actions.boundingBox(), await answer.boundingBox()]
      expect(actionsBox!.y).toBeGreaterThan(answerBox!.y + answerBox!.height - 1)
      await expect(actions.getByRole('button', { name: /^copy$|^복사$/i })).toBeVisible()
    } finally {
      await page.request.delete(`/api/v1/sessions/${sessionId}?cluster=self`, { headers: XRW, failOnStatusCode: false })
    }
  })

  test('the action row stays closed while the answer comes, then opens and its usage and Copy fade in', async ({ page }) => {
    test.skip(!kitOn('E2E_AI_MODEL'), 'needs a real model answer (E2E_AI_MODEL=1)')
    test.setTimeout(150_000)
    await page.goto('/ai-chat')
    await page.waitForLoadState('networkidle')
    const input = page.getByPlaceholder(/메시지|message|질문|ask/i)
    await input.fill('한 문장으로 인사해줘')
    // the screen makes the conversation for the first question; it is removed after, as the test above removes its own
    const created = page.waitForResponse((r) => /\/api\/v1\/sessions(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 15_000 })
    await page.getByRole('button', { name: /전송|send/i }).click()
    const sessionId = withUndo((await (await created).json()).id as string, (i) => page.request.delete(`/api/v1/sessions/${i}`, { headers: XRW, failOnStatusCode: false }))
    try {
      await expect(input).toBeDisabled({ timeout: 15_000 })

      const bubble = page.locator(ASSISTANT).last()
      const row = bubble.getByTestId('message-actions-row')
      const actions = bubble.getByTestId('message-actions')
      // no space kept for it while the answer comes, and nothing in it can be reached
      expect(await row.evaluate((el) => el.getBoundingClientRect().height)).toBe(0)
      expect(await actions.evaluate((el) => (el as HTMLElement).inert)).toBe(true)

      await expect(input).toBeEnabled({ timeout: 120_000 })
      // the space opens (mt-3 + a row as high as its xsmall buttons, h-8: 10.8 + 28.8 px) and then the row fades in
      await expect.poll(() => row.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(40)
      await expect.poll(() => actions.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
      await expect(actions.getByRole('button', { name: /^copy$|^복사$/i })).toBeVisible()
      await expect(actions.getByTestId('turn-usage')).toHaveText(/tokens|토큰/)
    } finally {
      await page.request.delete(`/api/v1/sessions/${sessionId}`, { headers: XRW, failOnStatusCode: false })
    }
  })
})

// After a test that did not pass, the undos it registered with withUndo run as well: a test that times out has its
// request context and browser ended before its own finally runs, if it runs at all. Each undo is safe to run twice.
const undos: (() => unknown)[] = []
function withUndo<T>(value: T, undo: (value: T) => unknown): T {
  undos.push(() => undo(value))
  return value
}
test.afterEach(async ({}, testInfo) => {
  const registered = undos.splice(0).reverse()
  if (testInfo.status === 'passed' || testInfo.status === 'skipped') return
  for (const undo of registered) await (async () => undo())().catch(() => undefined)
})
