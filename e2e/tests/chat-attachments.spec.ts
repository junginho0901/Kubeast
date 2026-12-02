import { test, expect, type Page } from '@playwright/test'

// Files in a chat question (chart ai.attachments). Off — the install's default — the floating chat and AI Chat show no
// attach button. On is stood in for: /cluster/features answers the limits and the floating chat's session and stream
// are stubbed, so no model is called and the install keeps its switch. What the browser sends is read from the stubbed
// request: the files of the question, then the same files again as earlier_attachments with the next question.

const XRW = { 'X-Requested-With': 'XMLHttpRequest' }
const LIMITS = {
  maxImages: 8, maxImageMB: 20, imageMaxEdge: 2576, maxTextFiles: 10, maxTextFileMB: 2, maxTextChars: 200000,
  maxRequestMB: 25, resendTurns: 0,
}
// a 2×2 PNG the browser can decode
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGMwSJgARAwQCgAeDgSBHTXVHgAAAABJRU5ErkJggg==',
  'base64',
)
const LOG = 'line one\nERROR the database did not answer\n'
const SESSION = 'e2e-attachments'

async function attachmentsOnTheServer(page: Page): Promise<boolean> {
  const res = await page.request.get('/api/v1/cluster/features?cluster=self', { headers: XRW })
  expect(res.ok(), `features: ${res.status()}`).toBeTruthy()
  return Boolean((await res.json())?.ai?.attachments)
}

async function turnOn(page: Page, limits = LIMITS) {
  await page.route(/\/api\/v1\/cluster\/features(\?|$)/, async (route) => {
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { ...body, ai: { ...(body.ai ?? {}), enabled: true, attachments: limits } } })
  })
}

// The floating chat's session and stream; each request's body is kept, and the stream answers the question as the
// server would save it (one line per file) when it carried files.
async function stubFloating(page: Page) {
  const bodies: Record<string, any>[] = []
  await page.route(/\/api\/v1\/sessions(\?|$)/, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ json: { id: SESSION, title: 'New Chat', created_at: '', updated_at: '', message_count: 0 } })
      : route.fallback(),
  )
  await page.route(new RegExp(`/api/v1/sessions/${SESSION}(\\?|$)`), (route) =>
    route.fulfill({ json: { id: SESSION, title: 'New Chat', created_at: '', updated_at: '', messages: [] } }),
  )
  await page.route(new RegExp(`/api/v1/ai/sessions/${SESSION}/floating-chat`), async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>
    bodies.push(body)
    const lines = (body.attachments ?? []).map((a: any, i: number) =>
      a.kind === 'image' ? `[image attached: ${a.name} · 1 KB · sha256:${String(i).repeat(12)}]` : `[file attached: ${a.name} · 2 lines · sha256:${String(i).repeat(12)}]`)
    const events = [
      ...(lines.length ? [{ question: `${body.message}\n\n${lines.join('\n')}` }] : []),
      { content: 'Read them.' },
    ]
    await route.fulfill({ contentType: 'text/event-stream', body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n' })
  })
  return bodies
}

async function openFloating(page: Page) {
  await page.goto('/?cluster=self')
  await page.waitForLoadState('networkidle')
  if ((await page.getByTestId('floating-chat-panel').count()) === 0) await page.getByTestId('floating-chat-toggle').click()
  return page.getByTestId('floating-chat-panel')
}

test.describe('files in a chat question', () => {
  test('off: neither chat has an attach button', async ({ page }) => {
    test.skip(await attachmentsOnTheServer(page), 'this install has ai.attachments on; the off check needs it off')
    const panel = await openFloating(page)
    await expect(panel.getByTestId('floating-chat-input')).toBeVisible()
    await expect(panel.getByTestId('chat-attach')).toHaveCount(0)
    await page.goto('/ai-chat?cluster=self')
    await expect(page.getByTestId('chat-input')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('chat-attach')).toHaveCount(0)
  })

  test('on: the floating chat sends a picked image and log, shows them as chips, and sends them again with the next question', async ({ page }) => {
    await turnOn(page)
    const bodies = await stubFloating(page)
    const panel = await openFloating(page)
    await expect(panel.getByTestId('chat-attach')).toBeVisible({ timeout: 15_000 })
    await panel.getByTestId('chat-attach-input').setInputFiles([
      { name: 'shot.png', mimeType: 'image/png', buffer: PNG },
      { name: 'app.log', mimeType: 'text/plain', buffer: Buffer.from(LOG) },
    ])
    await expect(panel.getByTestId('chat-attachment-chip')).toHaveCount(2, { timeout: 20_000 })
    await expect(panel.getByTestId('chat-attachment-warning')).toBeVisible()

    const input = panel.getByTestId('floating-chat-input')
    await input.fill('what broke?')
    await input.press('Enter')
    await expect(panel.getByText('Read them.')).toBeVisible({ timeout: 20_000 })
    expect(bodies[0].attachments.map((a: any) => [a.kind, a.name, a.media_type])).toEqual([
      ['image', 'shot.png', 'image/png'], ['text', 'app.log', 'text/plain'],
    ])
    expect(Buffer.from(bodies[0].attachments[1].data, 'base64').toString('utf-8')).toBe(LOG)
    expect(bodies[0].earlier_attachments).toBeUndefined()
    // the chips left the input and are on the question, kept in this tab
    await expect(panel.getByTestId('chat-attachment-chip')).toHaveCount(0)
    await expect(panel.getByTestId('chat-message-file')).toHaveCount(2)
    await expect(panel.locator('[data-testid="chat-message-file"][data-kept="true"]')).toHaveCount(2)

    await input.fill('and the second line?')
    await input.press('Enter')
    await expect.poll(() => bodies.length, { timeout: 20_000 }).toBe(2)
    expect(bodies[1].attachments).toBeUndefined()
    expect(bodies[1].earlier_attachments.map((a: any) => a.name)).toEqual(['shot.png', 'app.log'])
  })

  test('on: a question the server refuses for its files says why and is back in the input, its files to add again', async ({ page }) => {
    await turnOn(page)
    const bodies = await stubFloating(page)
    // a route added later answers first: ai-service's 413 for an image past maxImageMB
    await page.route(new RegExp(`/api/v1/ai/sessions/${SESSION}/floating-chat`), async (route) => {
      bodies.push(route.request().postDataJSON() as Record<string, any>)
      await route.fulfill({
        status: 413, contentType: 'application/json',
        body: JSON.stringify({ detail: 'shot.png: an image may be 20 MB at most', error_key: 'attachmentImageTooLarge', error_args: { name: 'shot.png', mb: 20 } }),
      })
    })
    const panel = await openFloating(page)
    await expect(panel.getByTestId('chat-attach')).toBeVisible({ timeout: 15_000 })
    await panel.getByTestId('chat-attach-input').setInputFiles([{ name: 'shot.png', mimeType: 'image/png', buffer: PNG }])
    await expect(panel.getByTestId('chat-attachment-chip')).toHaveCount(1, { timeout: 20_000 })

    const input = panel.getByTestId('floating-chat-input')
    await input.fill('what broke?')
    await input.press('Enter')
    await expect(panel.getByTestId('floating-messages')).toContainText(/shot\.png.*20 MB/, { timeout: 20_000 })
    expect(bodies.map((b) => b.attachments?.map((a: any) => a.name))).toEqual([['shot.png']])
    await expect(input).toHaveValue('what broke?')
    await expect(panel.getByTestId('chat-attachment-chip')).toHaveCount(0)
  })

  test('on: a file past a limit or of another kind is refused at once with why, and a paste adds an image', async ({ page }) => {
    await turnOn(page, { ...LIMITS, maxImages: 1 })
    await stubFloating(page)
    const panel = await openFloating(page)
    await expect(panel.getByTestId('chat-attach')).toBeVisible({ timeout: 15_000 })
    await panel.getByTestId('chat-attach-input').setInputFiles([
      { name: 'one.png', mimeType: 'image/png', buffer: PNG },
      { name: 'two.png', mimeType: 'image/png', buffer: PNG },
      { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') },
    ])
    await expect(panel.getByTestId('chat-attachment-chip')).toHaveCount(1, { timeout: 20_000 })
    const refusals = panel.getByTestId('chat-attachment-refusals')
    await expect(refusals).toContainText('two.png')
    await expect(refusals).toContainText('notes.pdf')

    // a paste of a file on the input's box is a file of the question
    await panel.getByTestId('chat-attachment-remove').click()
    await expect(panel.getByTestId('chat-attachment-chip')).toHaveCount(0)
    await panel.getByTestId('floating-chat-input').evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const data = new DataTransfer()
      data.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, PNG.toString('base64'))
    await expect(panel.getByTestId('chat-attachment-chip')).toHaveCount(1, { timeout: 20_000 })
    await expect(panel.getByTestId('chat-attachment-chip')).toContainText('pasted.png')
  })
})
