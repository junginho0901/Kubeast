import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'
import CustomDropdown from './CustomDropdown'

// A field narrower than its chosen label cut it: in a column of a grid its width is the grid's, so a longer translation
// (a pseudo-locale run, words about 40% longer) lost the end of "Same as alert investigations" on AI Models.

const render = (props: { wrap?: boolean; size?: 'sm' | 'md' | 'lg' }) => renderToStaticMarkup(createElement(CustomDropdown, {
  options: [{ value: '', label: 'Same as alert investigations' }], value: '', onChange: () => {}, testId: 't', ...props,
}))

describe('a chosen label longer than its field', () => {
  it('goes on to a second line in a field that wraps, which keeps the height of its size on one line', () => {
    const html = render({ wrap: true })
    expect(html).toMatch(/data-testid="t"[^>]* class="w-full min-h-9 py-1.5 px-3 text-sm /)
    expect(html).toContain('<span class="[overflow-wrap:anywhere]">Same as alert investigations</span>')
    expect(html).not.toContain('truncate')
    expect(render({ wrap: true, size: 'sm' })).toContain('class="w-full min-h-8 py-1 px-3 text-xs ')
  })

  it('is cut as before in a field that does not', () => {
    const html = render({})
    expect(html).toMatch(/class="w-full h-9 px-3 text-sm /)
    expect(html).toContain('<span class="truncate">Same as alert investigations</span>')
  })
})
