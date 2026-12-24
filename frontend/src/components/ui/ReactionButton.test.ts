import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import { ReactionButton } from './ReactionButton'

describe('ReactionButton', () => {
  it('is a pressed pill with its count', () => {
    const out = renderToStaticMarkup(createElement(ReactionButton, { pressed: true, icon: 'i', count: 3, tone: 'positive', 'aria-label': 'Good' }))
    expect(out).toBe('<button type="button" aria-pressed="true" aria-label="Good" class="btn-row reaction-button reaction-positive">i<span class="reaction-count">3</span></button>')
  })

  it('takes no press while loading', () => {
    const onClick = vi.fn()
    const el = ReactionButton({ pressed: false, icon: 'i', loading: true, onClick })
    el.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
    expect(onClick).not.toHaveBeenCalled()
  })
})
