import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import { ActionButton } from './ActionButton'
import { ToggleButton } from './ToggleButton'

describe('ToggleButton', () => {
  it('says whether it is pressed and asks for the other state', () => {
    const onPressedChange = vi.fn()
    ToggleButton({ pressed: false, onPressedChange }).props.onClick({})
    expect(onPressedChange).toHaveBeenCalledWith(true)
    expect(renderToStaticMarkup(createElement(ToggleButton, { pressed: true, onPressedChange }, 'On'))).toBe('<button type="button" aria-pressed="true" class="btn-row">On</button>')
  })

  it('takes no press while loading', () => {
    const onPressedChange = vi.fn()
    const outer = ToggleButton({ pressed: false, onPressedChange, loading: true })
    expect(outer.type).toBe(ActionButton)
    ActionButton(outer.props).props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
    expect(onPressedChange).not.toHaveBeenCalled()
  })
})
