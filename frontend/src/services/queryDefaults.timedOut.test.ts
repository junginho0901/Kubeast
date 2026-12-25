import { describe, expect, it, vi } from 'vitest'

// the real client and the window it reads at import (as queryDefaults.test.ts): retryUnlessTimedOut asks it whether a
// failure is a refusal
vi.hoisted(() => {
  const document: Record<string, unknown> = { nodeType: 9, addEventListener() {}, removeEventListener() {}, activeElement: null, body: null }
  const window = Object.assign(new EventTarget(), { document, location: { search: '', pathname: '/' }, HTMLIFrameElement: class {} })
  document.defaultView = window
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', document)
})

import { retryUnlessTimedOut } from './queryDefaults'

describe('a timeline read that ran out of time', () => {
  const retry = retryUnlessTimedOut(1)

  it('is not tried again', () => {
    expect(retry(0, { code: 'ECONNABORTED' })).toBe(false)
    expect(retry(0, { response: { status: 504 } })).toBe(false)
  })

  it('leaves other failures their one retry', () => {
    expect(retry(0, { response: { status: 500 } })).toBe(true)
    expect(retry(1, { response: { status: 500 } })).toBe(false)
    expect(retry(0, { response: { status: 403 } })).toBe(false)
  })
})
