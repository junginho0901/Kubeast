import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'
import * as icons from '@/components/ui/icons'
import { Box, CircleAlert, Star, X } from '@/components/ui/icons'

const draw = (icon: typeof X, props: object = {}) => renderToStaticMarkup(createElement(icon, props))

describe('the icons file', () => {
  it('names every drawing and hides it from a screen reader unless it is named', () => {
    expect(draw(X)).toContain('data-icon="x"')
    expect(draw(X)).toContain('aria-hidden="true"')
    expect(draw(X, { 'aria-label': 'Close' })).not.toContain('aria-hidden')
    expect(draw(CircleAlert)).toContain('data-icon="alert-circle"')
    expect(draw(Box)).toContain('data-icon="box"')
  })

  // a new version of the SEED package must still hand over its paths
  it('draws every icon where the stylesheet decides', () => {
    for (const [name, icon] of Object.entries(icons)) expect(draw(icon), name).toMatch(/<(path|circle|rect|line|polyline)\b/)
  })

  it('draws one weight at 16px and under or for on and off, and both where the stylesheet decides', () => {
    for (const props of [{ className: 'h-4 w-4' }, { size: 14 }]) expect(draw(X, props)).not.toContain('icon-line')
    expect(draw(X, { className: 'h-6 w-6' })).toContain('class="icon-fill"')
    expect(draw(X, { className: 'h-6 w-6' })).toContain('class="icon-line"')
    expect(draw(Star, { on: true, className: 'h-4 w-4' })).not.toBe(draw(Star, { on: false, className: 'h-4 w-4' }))
  })

  it('draws lucide with the stroke of SEED', () => {
    expect(draw(Box, { className: 'h-4 w-4' })).toContain('stroke-width="2.4"')
    expect(draw(Box)).toContain('stroke-width="2"')
  })
})
