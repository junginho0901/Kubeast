import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'
import { Switch } from './Switch'

describe('Switch', () => {
  it('is a switch with a thumb, named by its label or aria-label', () => {
    const bare = renderToStaticMarkup(createElement(Switch, { checked: true, onCheckedChange: () => {}, 'aria-label': 'Live' }))
    expect(bare).toBe('<button type="button" role="switch" aria-checked="true" aria-label="Live" class="switch"><span></span></button>')
    const words = renderToStaticMarkup(createElement(Switch, { checked: false, onCheckedChange: () => {}, label: 'Live', hint: 'h' }))
    expect(words).toContain('<span class="switch"><span></span></span><span class="switch-label">Live</span>')
    expect(words).toMatch(/aria-describedby="([^"]+)".*id="\1"/)
  })

  it('is busy while loading', () => {
    expect(renderToStaticMarkup(createElement(Switch, { checked: false, onCheckedChange: () => {}, 'aria-label': 'a', loading: true }))).toMatch(/aria-busy="true".*animate-spin/)
  })
})
