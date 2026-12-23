import { describe, expect, it, vi } from 'vitest'

import { focusSpanButton, spanButtonOf } from './spanFocus'

const rootWith = (buttons: Record<string, { focus: () => void }>) => ({
  querySelector: (selector: string) => {
    const m = /^button\[data-span-id="(.*)"\]$/.exec(selector)
    return m ? buttons[m[1].replace(/\\(["\\])/g, '$1')] ?? null : null
  },
}) as unknown as ParentNode

describe('closing a span pane returns the focus to the button that opened it', () => {
  it('focuses the button of that span and no other', () => {
    const a = { focus: vi.fn() }
    const b = { focus: vi.fn() }
    expect(focusSpanButton(rootWith({ a, b }), 'b')).toBe(true)
    expect(b.focus).toHaveBeenCalledTimes(1)
    expect(a.focus).not.toHaveBeenCalled()
  })
  it('quotes a span id that holds a quote or a backslash in the selector', () => {
    const odd = { focus: vi.fn() }
    expect(focusSpanButton(rootWith({ 'x"\\y': odd }), 'x"\\y')).toBe(true)
    expect(odd.focus).toHaveBeenCalledTimes(1)
  })
  it('does nothing without the button or the root', () => {
    expect(focusSpanButton(rootWith({}), 'gone')).toBe(false)
    expect(spanButtonOf(null, 'a')).toBeNull()
  })
})
