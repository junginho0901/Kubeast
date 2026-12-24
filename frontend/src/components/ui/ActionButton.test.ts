import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { ActionButton, LinkActionButton } from './ActionButton'

const html = (el: ReactElement) => renderToStaticMarkup(el)
const press = () => ({ preventDefault: vi.fn(), stopPropagation: vi.fn() })

describe('ActionButton', () => {
  it('keeps the old classes, a button by type and medium by size', () => {
    const out = html(createElement(ActionButton, { variant: 'brandSolid' }, 'Save'))
    expect(out).toBe('<button type="button" class="btn btn-primary h-10 text-sm inline-flex items-center justify-center gap-1.5">Save</button>')
    expect(html(createElement(ActionButton, { size: 'xsmall', variant: 'criticalWeak' }, 'x'))).toContain('class="btn-row-danger"')
    expect(html(createElement(ActionButton, { pressed: true }, 'x'))).toContain('aria-pressed="true"')
  })

  it('is busy while loading, keeps its words and takes no second press', () => {
    const onClick = vi.fn()
    const el = ActionButton({ loading: true, onClick, children: 'Save' })
    const e = press()
    el.props.onClick(e)
    expect(onClick).not.toHaveBeenCalled()
    expect(e.preventDefault).toHaveBeenCalled()
    const out = html(el)
    expect(out).toContain('aria-busy="true"')
    expect(out).toContain('<span class="btn-content">Save</span>')
    expect(out).not.toContain('disabled')
    const idle = ActionButton({ onClick, children: 'Save' })
    idle.props.onClick(press())
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('draws a link that looks like a button and is shut when disabled', () => {
    const out = html(createElement(MemoryRouter, null, createElement(LinkActionButton, { to: '/a', disabled: true }, 'Open')))
    expect(out).toContain('href="/a"')
    expect(out).toContain('aria-disabled="true"')
    expect(out).toContain('btn btn-secondary')
  })
})
