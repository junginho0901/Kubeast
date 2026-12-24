import { describe, expect, it } from 'vitest'
import { pressesHost, tipAfter, titleBack } from './tooltipFollow'

const host = (attributes: Record<string, string>, isConnected = true) => ({
  isConnected,
  hasAttribute: (name: string) => name in attributes,
  getAttribute: (name: string) => attributes[name] ?? null,
})

describe('a showing tooltip follows its element', () => {
  it('takes the new words when the title is rewritten (Send turning into Stop)', () => {
    expect(tipAfter(host({ title: 'Stop', 'data-title': 'Send' }), ['title'])).toBe('Stop')
    expect(tipAfter(host({ title: '', 'data-title': 'Stop' }), ['title'])).toBe('Stop')
  })

  it('closes when the element leaves the page', () => {
    expect(tipAfter(host({ 'data-title': 'Line' }, false), [null])).toBeNull()
  })

  it('closes when the title disappears while it shows, and puts none back', () => {
    const gone = host({ 'data-title': 'Line' })
    expect(tipAfter(gone, ['title'])).toBeNull()
    expect(titleBack(gone)).toBeNull()
    expect(titleBack(host({ title: '', 'data-title': 'Line' }))).toBe('Line')
    expect(titleBack(host({ title: 'Stop', 'data-title': 'Send' }))).toBeNull()
  })

  it('closes when the element is turned off while it shows', () => {
    expect(tipAfter(host({ 'data-title': 'Send', disabled: '' }), ['disabled'])).toBeNull()
    expect(tipAfter(host({ 'data-title': 'Send', 'aria-disabled': 'true' }), ['aria-disabled'])).toBeNull()
  })

  it('stays on an element that was off already, and on one turned back on', () => {
    expect(tipAfter(host({ title: '', 'data-title': 'Why not', disabled: '' }), [null])).toBe('Why not')
    expect(tipAfter(host({ title: '', 'data-title': 'Send', 'aria-disabled': 'false' }), ['aria-disabled'])).toBe('Send')
  })

  it('goes on a key press as on a pointer press', () => {
    expect(['Enter', ' ', 'Tab', 'a'].map(pressesHost)).toEqual([true, true, false, false])
  })
})
