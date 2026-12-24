import { expect, type Page } from '@playwright/test'

// Explore's query box is a Monaco editor (explore/QueryEditor.tsx): there is no input to fill. The frame carries
// data-testid="explore-query" and the text it holds as data-value; a text is put in through the editor's own input.

const box = (page: Page) => page.getByTestId('explore-query')

/** Replaces the box's text: focus the editor, select all, then insert the text (an empty one deletes). */
export async function setQuery(page: Page, text: string): Promise<void> {
  // monaco loads on first use: the editor's view is there when the lazy chunk is in
  await box(page).locator('.monaco-editor').first().click({ timeout: 30_000 })
  await page.keyboard.press('ControlOrMeta+a')
  if (text === '') await page.keyboard.press('Backspace')
  else await page.keyboard.insertText(text)
  // Select-all did not take on every machine (a Mac run left the old text): empty the box key by key instead,
  // from the end of the text, with the end-of-document key of the platform Monaco runs on
  // the value follows the keys a moment later: wait for it before judging that the keys did not take
  const took = await expect.poll(() => readQuery(page), { timeout: 1_000 }).toBe(text).then(() => true, () => false)
  if (!took) {
    await clearFromEnd(page)
    if (text !== '') await page.keyboard.insertText(text)
  }
  await expect(box(page)).toHaveAttribute('data-value', text)
}

// Monaco's cursorBottom is Cmd+Down on a Mac and Ctrl+End elsewhere; ControlOrMeta+End is Cmd+End on a Mac, which is not it.
const END_OF_TEXT = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End'

async function clearFromEnd(page: Page): Promise<void> {
  // an open suggestion list takes Meta+ArrowDown as "next suggestion" on a Mac: close it first, as runWithEnter does
  await page.keyboard.press('Escape')
  await page.keyboard.press(END_OF_TEXT)
  await page.keyboard.press('End')
  for (let left = (await readQuery(page)).length; left > 0; left--) await page.keyboard.press('Backspace')
}

/** The text the box holds. */
export async function readQuery(page: Page): Promise<string> {
  return (await box(page).getAttribute('data-value')) ?? ''
}

/** Expects the box to hold `text`. */
export async function expectQuery(page: Page, text: string, options?: { timeout?: number }): Promise<void> {
  await expect(box(page)).toHaveAttribute('data-value', text, options)
}

/** Enter in the box: a list open under it takes the pick on Enter, so it is closed first. */
export async function runWithEnter(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await page.keyboard.press('Enter')
}
