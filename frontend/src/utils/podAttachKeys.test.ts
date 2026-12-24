import { describe, expect, it } from 'vitest'
import { ATTACH_HOLD_MS, createAttachKeys } from './podAttachKeys'

describe('the keys an Attach window keeps back', () => {
  it('keeps back the first Ctrl-C, Ctrl-D, Ctrl-\\ and Ctrl-Z and sends the second within 3 seconds', () => {
    let t = 1000
    const keys = createAttachKeys(() => t)
    for (const [key, name] of [['\x03', 'Ctrl-C'], ['\x04', 'Ctrl-D'], ['\x1c', 'Ctrl-\\'], ['\x1a', 'Ctrl-Z']]) {
      expect(keys(key)).toEqual({ send: '', held: name, dropped: null })
      t += 500
      expect(keys(key)).toEqual({ send: key, held: null, dropped: null })
      t += 10
      expect(keys(key).send).toBe('') // the pair was used up: the next press is a first one again
    }
  })

  it('does not send a second press that came after the time', () => {
    let t = 0
    const keys = createAttachKeys(() => t)
    keys('\x03')
    t += ATTACH_HOLD_MS + 1
    expect(keys('\x03')).toEqual({ send: '', held: 'Ctrl-C', dropped: null })
  })

  it('does not take one key as the pair of another', () => {
    const keys = createAttachKeys(() => 0)
    keys('\x03')
    expect(keys('\x04').send).toBe('')
    expect(keys('\x1a').send).toBe('')
  })

  it('never sends Ctrl-S, pressed once or twice, and sends Ctrl-Q', () => {
    const keys = createAttachKeys(() => 0)
    expect(keys('\x13')).toEqual({ send: '', held: null, dropped: 'Ctrl-S' })
    expect(keys('\x13')).toEqual({ send: '', held: null, dropped: 'Ctrl-S' })
    expect(keys('\x11')).toEqual({ send: '\x11', held: null, dropped: null })
  })

  it('does not count a key held down as the second press', () => {
    const keys = createAttachKeys(() => 0)
    expect(keys('\x03', false).held).toBe('Ctrl-C')
    for (let i = 0; i < 20; i++) expect(keys('\x03', true)).toEqual({ send: '', held: null, dropped: null })
    // the key was let go and pressed once more within the time: that is the second press
    expect(keys('\x03', false).send).toBe('\x03')
  })

  it('sends ordinary keys and escape sequences as they are', () => {
    const keys = createAttachKeys(() => 0)
    expect(keys('ls\r')).toEqual({ send: 'ls\r', held: null, dropped: null })
    expect(keys('\x1b[A')).toEqual({ send: '\x1b[A', held: null, dropped: null })
  })

  it('drops every held and never-sent character from pasted text and never counts them as a press', () => {
    const keys = createAttachKeys(() => 0)
    expect(keys('a\x03b\x04c\x1cd\x1ae\x13f')).toEqual({ send: 'abcdef', held: null, dropped: null })
    expect(keys('\x03').send).toBe('') // still a first press
  })
})
