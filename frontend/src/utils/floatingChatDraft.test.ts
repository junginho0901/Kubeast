import { describe, expect, it, vi } from 'vitest'

import { listenForFloatingChatDraft, openFloatingChatWith } from './floatingChatDraft'

describe('the floating chat draft', () => {
  it('reaches a listener as the text and stops after the listener is removed', () => {
    const target = new EventTarget()
    const seen = vi.fn()
    const stop = listenForFloatingChatDraft(seen, target)
    openFloatingChatWith('This panel: CPU\n', target)
    expect(seen).toHaveBeenCalledWith('This panel: CPU\n')
    stop()
    openFloatingChatWith('again', target)
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('ignores an event whose detail is not text', () => {
    const target = new EventTarget()
    const seen = vi.fn()
    listenForFloatingChatDraft(seen, target)
    target.dispatchEvent(new CustomEvent('kubeast:floating-chat-draft', { detail: 3 }))
    expect(seen).not.toHaveBeenCalled()
  })
})
