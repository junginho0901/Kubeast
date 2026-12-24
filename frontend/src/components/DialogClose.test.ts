import { readdirSync, readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DialogClose } from './DialogClose'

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
    const users = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.tsx'))
      .map((file) => ({ file, text: readFileSync(new URL(file, root), 'utf8') }))
      .filter(({ text }) => /<DialogClose\b/.test(text))
    expect(users.length).toBeGreaterThanOrEqual(10)
    for (const { file, text } of users) {
      const drawn = text.match(/<DialogClose\b/g)!
      expect(text.match(/<DialogClose\b[^\n]*\/>\n\s*<\/div>/g) ?? [], file).toHaveLength(drawn.length)
    }
  })
})
