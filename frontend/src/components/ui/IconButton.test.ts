import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import { IconButton } from './IconButton'

describe('IconButton', () => {
  it('is named and sized by the old classes', () => {
    const out = renderToStaticMarkup(createElement(IconButton, { 'aria-label': 'Close', icon: 'x', size: 'tiny', hitArea: true }))
    expect(out).toBe('<button type="button" aria-label="Close" class="btn-icon btn-small hit-area-40">x</button>')
  })

  it('draws the circle for the icon while loading and takes no press', () => {
    const onClick = vi.fn()
    const el = IconButton({ 'aria-label': 'Refresh', icon: 'x', loading: true, onClick })
    el.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
    expect(onClick).not.toHaveBeenCalled()
    expect(renderToStaticMarkup(el)).toMatch(/aria-busy="true".*animate-spin/)
  })

  it('has no type without a name', () => {
    // @ts-expect-error aria-label is required
    expect(createElement(IconButton, { icon: 'x' })).toBeTruthy()
  })
})
