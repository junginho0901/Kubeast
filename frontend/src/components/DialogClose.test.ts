import { readdirSync, readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'
import { DialogClose } from './ui/DialogClose'

// A window that gained a close button keeps the control it opened on and its Tab order: ModalOverlay focuses the first
// control of the window, so the button is drawn last. Escape stays ModalOverlay's own, through its onClose.
describe('the close button of a window with its own frame', () => {
  it('is named, and shut while the window says so', () => {
    const open = renderToStaticMarkup(createElement(DialogClose, { onClose: () => {} }))
    expect(open).toMatch(/<button type="button" aria-label="[^"]+" class="btn-icon hit-area-40 [^"]*">/)
    expect(renderToStaticMarkup(createElement(DialogClose, { onClose: () => {}, disabled: true }))).toContain('disabled=""')
  })

  it('sticks inside its window: its row has no negative margin to leave it by', () => {
    const row = renderToStaticMarkup(createElement(DialogClose, { onClose: () => {} })).match(/^<span class="([^"]+)"/)![1].split(' ')
    expect(row).toContain('sticky')
    expect(row.filter((c) => /^-m/.test(c))).toEqual([])
  })

  it('is the last thing in each window that draws it', () => {
    const root = new URL('..', import.meta.url)
    const windows = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.tsx'))
      .map((file) => ({ file, text: readFileSync(new URL(file, root), 'utf8') }))
      .filter(({ text }) => /<(?:DialogOverlay|ModalOverlay|Dialog|ModalFrame)\b/.test(text))
    // how many of the close buttons a source draws have something after them; a Dialog draws its own close button
    const notLast = (text: string) => (text.match(/<DialogClose\b/g) ?? []).length - (text.match(/<DialogClose\b[^\n]*\/>\n\s*<\/[A-Za-z.]+>/g) ?? []).length
    expect(windows.filter(({ text }) => notLast(text) > 0).map((w) => w.file)).toEqual([])
    expect(windows.length, 'files with a window were read').toBeGreaterThan(20)
    expect(['<DialogClose onClose={close} />\n</div>', '<DialogClose onClose={close} />\n<p>after</p>'].map(notLast)).toEqual([0, 1])
  })
})
