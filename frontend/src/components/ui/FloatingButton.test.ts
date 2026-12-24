import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import { FloatingButton, JumpToLatest } from './FloatingButton'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

describe('FloatingButton', () => {
  it('is named, and toned', () => {
    const out = renderToStaticMarkup(createElement(FloatingButton, { icon: 'i', tone: 'brand', 'aria-label': 'Chat' }))
    expect(out).toBe('<button type="button" aria-label="Chat" class="floating-button floating-button-brand">i</button>')
  })

  it('jumps to the latest with the same name and test id as before', () => {
    const out = renderToStaticMarkup(createElement(JumpToLatest, { onClick: () => {} }))
    expect(out).toContain('aria-label="aiChat.jumpToLatest"')
    expect(out).toContain('data-testid="jump-to-latest"')
  })

  it('takes no press while loading', () => {
    const onClick = vi.fn()
    const el = FloatingButton({ icon: 'i', 'aria-label': 'a', loading: true, onClick })
    el.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
    expect(onClick).not.toHaveBeenCalled()
  })
})
