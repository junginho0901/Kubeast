import { test, expect, type Page } from '@playwright/test'
import { kitOn } from './kit-flag'

// How chat answers show (AI chat and the floating chat): the Kubeast icon by each answer, tables with row and column
// lines, a stopped answer that keeps its text and says its usage is not available (also after a reload), a list that
// follows new text only while the reader is at the bottom, and in the floating chat the waiting dots, the title and a
// copy icon by each finished answer. The table and icon test stores a conversation through the session API (no
// model); the scroll test answers the chat request in the browser with a fixed list (no model); the others need the
// dev default model.

const XRW = { 'X-Requested-With': 'XMLHttpRequest' }
const ASSISTANT = '[data-testid="chat-message"][data-message-role="assistant"]'
const STOPPED_RE = /Stopped · usage not available|멈춤 · 사용량을 표시할 수 없음/
const TABLE_ANSWER = ['Pods by phase:', '', '| Namespace | Running | Pending |', '|---|---|---|', '| default | 3 | 0 |', '| kube-system | 9 | 1 |'].join('\n')

async function newSession(page: Page, title: string, messages?: { role: string; content: string }[]): Promise<string> {
  const created = await page.request.post('/api/v1/sessions?cluster=self', { headers: XRW, data: { title } })
  expect(created.ok(), `create session: ${created.status()}`).toBeTruthy()
  const id = withUndo((await created.json()).id as string, (i) => dropSession(page, i))
  if (messages) {
    const saved = await page.request.post(`/api/v1/sessions/${id}/messages?cluster=self`, { headers: XRW, data: { messages } })
    expect(saved.ok(), `save messages: ${saved.status()}`).toBeTruthy()
  }
  await page.goto('/ai-chat?cluster=self')
  await page.waitForLoadState('networkidle')
  await page.getByText(title, { exact: true }).first().click()
  return id
}

async function dropSession(page: Page, id: string) {
  await page.request.delete(`/api/v1/sessions/${id}?cluster=self`, { headers: XRW, failOnStatusCode: false })
}

function ask(page: Page, text: string) {
  return (async () => {
    await page.getByTestId('chat-input').fill(text)
    await page.getByRole('button', { name: /전송|send/i }).click()
  })()
}

test.describe('Chat answers', () => {
  test('answers carry the Kubeast icon and their tables have row and column lines', async ({ page }) => {
    const id = await newSession(page, `e2e-table-${Date.now().toString(36)}`, [
      { role: 'user', content: 'pods by phase' },
      { role: 'assistant', content: TABLE_ANSWER },
    ])
    try {
      const bubble = page.locator(ASSISTANT).last()
      await expect(bubble.getByTestId('assistant-avatar')).toHaveAttribute('src', '/icon.svg')
      const cell = bubble.getByTestId('chat-table').locator('td').first()
      await expect(cell).toHaveText('default')
      const borders = await cell.evaluate((el) => {
        const s = getComputedStyle(el)
        return [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth]
      })
      expect(borders).toEqual(['1px', '1px', '1px', '1px'])
    } finally {
      await dropSession(page, id)
    }
  })

  test('a stopped answer keeps its text and says the usage is not available, also after a reload', async ({ page }) => {
    test.skip(!kitOn('E2E_AI_MODEL'), 'needs a real model answer (E2E_AI_MODEL=1)')
    test.setTimeout(150_000)
    const title = `e2e-stop-${Date.now().toString(36)}`
    const id = await newSession(page, title)
    try {
      await ask(page, 'Kubernetes 의 Deployment, Service, Pod 의 차이를 아주 자세히 길게 설명해줘')
      const bubble = page.locator(ASSISTANT).last()
      // stop once the answer has started to show
      await expect.poll(async () => (await bubble.innerText()).length, { timeout: 90_000 }).toBeGreaterThan(40)
      await page.getByRole('button', { name: /^중단$|^stop$/i }).click()
      await expect(page.getByTestId('chat-input')).toBeEnabled({ timeout: 10_000 })
      await expect(bubble.getByTestId('turn-usage')).toHaveText(STOPPED_RE)

      // saved with the stopped marker and the text shown
      await expect.poll(async () => {
        const detail = await (await page.request.get(`/api/v1/sessions/${id}?cluster=self`, { headers: XRW })).json()
        const last = detail.messages[detail.messages.length - 1]
        return last.role === 'assistant' && last.content.length > 40 ? last.usage : null
      }).toEqual({ stopped: true })

      await page.reload()
      await page.getByText(title, { exact: true }).first().click()
      await expect(page.locator(ASSISTANT).last().getByTestId('turn-usage')).toHaveText(STOPPED_RE)
    } finally {
      await dropSession(page, id)
    }
  })

  test('scrolling up stops the list following new text; jumping to the latest follows again', async ({ page }) => {
    // no model: the chat request is answered in the browser with a fixed 120-line list, and the page clock is paused
    // so the typewriter shows the answer only as far as the test lets the clock run
    test.setTimeout(90_000)
    await page.clock.install()
    const id = await newSession(page, `e2e-scroll-${Date.now().toString(36)}`)
    const answer = Array.from({ length: 120 }, (_, i) => `- ${i + 1}\n`).join('')
    await page.route(new RegExp(`/api/v1/ai/sessions/${id}/chat`), async (route) => {
      const question = route.request().postDataJSON().message as string
      const saved = await page.request.post(`/api/v1/sessions/${id}/messages?cluster=self`, {
        headers: XRW, data: { messages: [{ role: 'user', content: question }, { role: 'assistant', content: answer }] },
      })
      expect(saved.ok(), `save messages: ${saved.status()}`).toBeTruthy()
      const body = `data: ${JSON.stringify({ content: answer })}\n\ndata: [DONE]\n\n`
      await route.fulfill({ contentType: 'text/event-stream', body })
    })
    try {
      await page.clock.pauseAt(Date.now() + 1000)
      await ask(page, '1부터 120까지 목록으로 써줘')
      const list = page.getByTestId('chat-messages')
      const overflow = () => list.evaluate((el) => el.scrollHeight - el.clientHeight)
      // let the typewriter run one tick at a time until the list overflows, with much of the answer still waiting
      await expect.poll(async () => { await page.clock.runFor(16); return overflow() }, { timeout: 10_000 }).toBeGreaterThan(400)
      const shown = await list.evaluate((el) => el.scrollHeight)

      // the reader scrolls up: the jump control shows and the view stays where the reader left it
      await list.hover()
      await page.mouse.wheel(0, -300)
      const jump = page.getByTestId('jump-to-latest')
      await expect(jump).toBeVisible()
      const left = await list.evaluate((el) => el.scrollTop)

      // new text comes in while the reader is up there: the list grows, the view does not move
      // (three ticks, so part of the answer is still to come after the jump)
      await page.clock.runFor(48)
      await expect.poll(() => list.evaluate((el) => el.scrollHeight), { timeout: 10_000 }).toBeGreaterThan(shown)
      expect(Math.abs((await list.evaluate((el) => el.scrollTop)) - left)).toBeLessThanOrEqual(2)

      await jump.click()
      await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(80)
      await expect(jump).toHaveCount(0)
      // the text after the jump grows the list and the view follows it to the bottom
      const jumped = await list.evaluate((el) => el.scrollHeight)
      await page.clock.runFor(48)
      await expect.poll(() => list.evaluate((el) => el.scrollHeight), { timeout: 10_000 }).toBeGreaterThan(jumped)
      await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(80)
      await page.clock.resume()
      await expect(page.getByTestId('chat-input')).toBeEnabled({ timeout: 15_000 })
      await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThanOrEqual(80)
    } finally {
      await dropSession(page, id)
    }
  })

  test('the floating chat waits with dots, shows its icon and title, and copies a finished answer', async ({ page, context }) => {
    test.skip(!kitOn('E2E_AI_MODEL'), 'needs a real model answer (E2E_AI_MODEL=1)')
    test.setTimeout(150_000)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto('/?cluster=self')
    await page.getByRole('button', { name: /Open AI Chat|AI Chat 열기/i }).click()
    await expect(page.getByText('AI Chat', { exact: true }).first()).toBeVisible()
    await expect(page.getByTestId('floating-title-icon')).toHaveAttribute('src', '/icon.svg')

    const input = page.getByTestId('floating-chat-input')
    await input.fill('Kubeast 가 뭔지 한 문장으로 말해줘')
    // the floating chat makes the conversation for its first question; it is removed after, as the tests above remove theirs
    const created = page.waitForResponse((r) => /\/api\/v1\/sessions(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 15_000 })
    await input.press('Enter')
    const sessionId = withUndo((await (await created).json()).id as string, (i) => dropSession(page, i))
    try {
      // the dots stand in the answer's place until its first letter
      await expect(page.getByTestId('floating-waiting')).toBeVisible({ timeout: 15_000 })

      const answer = page.getByTestId('floating-answer').last()
      const copy = answer.getByTestId('floating-copy')
      await expect(copy).toBeVisible({ timeout: 90_000 })
      await expect(answer.getByTestId('floating-assistant-avatar')).toHaveAttribute('src', '/icon.svg')
      await expect(page.getByTestId('floating-waiting')).toHaveCount(0)
      await copy.click()
      await expect(copy).toHaveAttribute('aria-label', /Copied|복사됨/)
      // what is copied is the answer as written (markdown, as AI Chat's copy), which is also what was saved
      const id = await page.evaluate(() => sessionStorage.getItem('kubest.floatingChat.sessionId'))
      const copied = (await page.evaluate(() => navigator.clipboard.readText())).trim()
      await expect.poll(async () => {
        const detail = await (await page.request.get(`/api/v1/sessions/${id}?cluster=self`, { headers: XRW })).json()
        const last = detail.messages?.[detail.messages.length - 1]
        return last?.role === 'assistant' ? last.content.trim() : null
      }).toBe(copied)
    } finally {
      await dropSession(page, sessionId)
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
