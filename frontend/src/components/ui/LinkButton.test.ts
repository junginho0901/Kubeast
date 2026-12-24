import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import { LinkButton } from './LinkButton'

describe('LinkButton', () => {
  it('is a button, or a link when it has an address', () => {
    expect(renderToStaticMarkup(createElement(LinkButton, { tone: 'critical', size: 'xs' }, 'Remove'))).toBe('<button type="button" class="link-button link-button-critical text-xs">Remove</button>')
    expect(renderToStaticMarkup(createElement(LinkButton, { href: 'https://example.com' }, 'Docs'))).toBe('<a href="https://example.com" class="link-button">Docs</a>')
  })

  it('takes no press while loading', () => {
    const onClick = vi.fn()
    const el = LinkButton({ loading: true, onClick, children: 'More' }) as unknown as { props: { onClick: (e: object) => void } }
    el.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
    expect(onClick).not.toHaveBeenCalled()
  })
})
