import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))
vi.mock('./consoleReads', () => ({ readTimeline: () => Promise.resolve(null) }))

import type { AnnoRow } from './annoList'
import { AnnoRows } from './AnnoListPanel'

// An annotations list row that can be picked holds a real button in its list item; the item itself keeps the list's role.

const rows: AnnoRow[] = [{ key: 'e0', atMs: 1_700_000_000_000, kind: 'event', tone: 'warning', title: 'BackOff', about: 'Pod web-1', message: 'back-off restarting' }]

describe('the annotations list rows', () => {
  it('put a button inside the list item when a click picks the row, and no role on the item', () => {
    const html = renderToStaticMarkup(createElement(AnnoRows, { rows, onPick: () => undefined }))
    expect(html).toMatch(/<li [^>]*data-testid="annolist-row"[^>]*><button [^>]*type="button"/)
    expect(html).not.toMatch(/<li [^>]*role=/)
  })

  it('draw no button when nothing picks the row', () => {
    const html = renderToStaticMarkup(createElement(AnnoRows, { rows }))
    expect(html).not.toContain('<button')
    expect(html).toContain('BackOff')
  })
})
