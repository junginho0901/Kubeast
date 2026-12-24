import { createElement, createRef } from 'react'
import { renderToString } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'

import { InputArea } from '@/components/FloatingAIChat/InputArea'
import { withDraft } from '@/components/FloatingAIChat/inputDraft'

// What the view page, the panel frame, the menu, the head line, the stat and the chat input pass on is drawn and checked in
// viewPageRender.test.ts, panelFrameRender.test.ts and renderWiring.test.ts (react-dom with a few DOM parts, renderTest.ts),
// so a changed or removed line fails there without a pattern in the source. What is left here is the draft's rule and
// the input's first drawing.

describe('the floating chat draft reaches the input', () => {
  const html = (draft?: { text: string }) =>
    renderToString(createElement(InputArea, { inputRef: createRef<HTMLTextAreaElement>(), onSubmit: () => true, onStop: () => undefined, isStreaming: false, draft }))

  it('starts the box with a draft that came before the window opened', () => {
    expect(html({ text: 'This panel: CPU' })).toContain('This panel: CPU')
    expect(html()).not.toContain('This panel: CPU')
  })

  it('puts a later draft in an empty box, and under the text of one that has some', () => {
    expect(withDraft('', 'a')).toBe('a')
    expect(withDraft('  ', 'a')).toBe('a')
    expect(withDraft('typed', 'a')).toBe('typed\na')
  })
})
