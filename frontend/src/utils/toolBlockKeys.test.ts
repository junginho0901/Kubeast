import { describe, expect, it } from 'vitest'
import { inTextField, isToolBlockKey, nextToolBlock } from './toolBlockKeys'

describe('keys between the tool calls of an answer', () => {
  it('step to the next or the previous button and stop at the ends', () => {
    expect(nextToolBlock(3, 0, 1)).toBe(1)
    expect(nextToolBlock(3, 1, -1)).toBe(0)
    expect(nextToolBlock(3, 2, 1)).toBeNull()
    expect(nextToolBlock(3, 0, -1)).toBeNull()
  })

  it('go to the first or the last button from elsewhere in the answer, and nowhere without a tool call', () => {
    expect(nextToolBlock(3, -1, 1)).toBe(0)
    expect(nextToolBlock(3, -1, -1)).toBe(2)
    expect(nextToolBlock(0, -1, 1)).toBeNull()
  })

  it('are ] and [ without a modifier, and not in a text field', () => {
    const plain = { ctrlKey: false, metaKey: false, altKey: false }
    expect(isToolBlockKey({ key: ']', ...plain })).toBe(true)
    expect(isToolBlockKey({ key: '[', ...plain })).toBe(true)
    expect(isToolBlockKey({ key: ']', ...plain, metaKey: true })).toBe(false)
    expect(isToolBlockKey({ key: 'j', ...plain })).toBe(false)
    expect(inTextField({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true)
    expect(inTextField({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true)
    expect(inTextField({ tagName: 'BUTTON' } as unknown as EventTarget)).toBe(false)
    expect(inTextField(null)).toBe(false)
  })
})
