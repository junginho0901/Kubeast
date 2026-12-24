import { describe, expect, it } from 'vitest'
import { opensGoTo, type GoToContext, type GoToKey } from './keys'

const key = (over: Partial<GoToKey> = {}): GoToKey => ({ code: 'KeyK', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, repeat: false, defaultPrevented: false, ...over })
const ctx = (over: Partial<GoToContext> = {}): GoToContext => ({ mac: false, enabled: true, windowOpen: false, open: false, target: null, ...over })
const within = (selector: string) => ({ closest: (s: string) => (s === selector ? {} : null) })

describe('Ctrl+K opens the Go to window', () => {
  it('Ctrl+K elsewhere, Command+K on a Mac, by the key place (a Korean input source too)', () => {
    expect(opensGoTo(key(), ctx())).toBe(true)
    expect(opensGoTo(key({ ctrlKey: false, metaKey: true }), ctx({ mac: true }))).toBe(true)
    expect(opensGoTo(key(), ctx({ mac: true }))).toBe(false)
    expect(opensGoTo(key({ ctrlKey: false, metaKey: true }), ctx())).toBe(false)
    expect(opensGoTo(key({ code: 'KeyL' }), ctx())).toBe(false)
  })

  it('leaves Alt, Shift, a held key, a composing input method and a key another handler took', () => {
    for (const over of [{ altKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }, { defaultPrevented: true }]) {
      expect(opensGoTo(key(over), ctx())).toBe(false)
    }
  })

  it('does not open over another window, over itself, in the kiosk or with the narrow menu open', () => {
    expect(opensGoTo(key(), ctx({ windowOpen: true }))).toBe(false)
    expect(opensGoTo(key(), ctx({ open: true }))).toBe(false)
    expect(opensGoTo(key(), ctx({ enabled: false }))).toBe(false)
  })

  it('is left to the Monaco editor and, with Ctrl, to a terminal; a Mac Command+K opens from a terminal', () => {
    expect(opensGoTo(key(), ctx({ target: within('.monaco-editor') }))).toBe(false)
    expect(opensGoTo(key({ ctrlKey: false, metaKey: true }), ctx({ mac: true, target: within('.monaco-editor') }))).toBe(false)
    expect(opensGoTo(key(), ctx({ target: within('.xterm') }))).toBe(false)
    expect(opensGoTo(key({ ctrlKey: false, metaKey: true }), ctx({ mac: true, target: within('.xterm') }))).toBe(true)
  })

  it('opens from a text field, as it types nothing', () => {
    expect(opensGoTo(key(), ctx({ target: { closest: () => null } }))).toBe(true)
  })
})
