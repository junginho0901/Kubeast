import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'
import { SegmentedControl } from './SegmentedControl'

const options = [{ value: 'a', label: 'A', hint: 'first' }, { value: 'b', label: 'B' }]
const html = (semantics?: 'radio') => renderToStaticMarkup(createElement(SegmentedControl<string>, { value: 'b', onValueChange: () => {}, 'aria-label': 'Mode', options, semantics }))

describe('SegmentedControl', () => {
  it('is a group of pressed buttons', () => {
    const out = html()
    expect(out).toContain('role="group"')
    expect(out).toContain('aria-label="Mode"')
    expect(out).toContain('class="seg"')
    expect(out.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(out).toContain('A: first')
    expect(out).toContain('data-indicator-mark')
  })

  it('as a radio group has one Tab stop', () => {
    const out = html('radio')
    expect(out).toContain('role="radiogroup"')
    expect(out.match(/role="radio"/g)).toHaveLength(2)
    expect(out.match(/tabindex="-1"/g)).toHaveLength(1)
    expect(out).not.toContain('aria-pressed')
  })
})
