import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { Tabs, type TabsProps } from './Tabs'

const tabs = [{ value: 'a', label: 'A', count: 2 }, { value: 'b', label: 'B', to: '/b' }, { value: 'c', label: 'C', disabled: true }]
const html = (props: Partial<TabsProps<string>>) => renderToStaticMarkup(
  createElement(MemoryRouter, null, createElement(Tabs<string>, { value: 'a', onValueChange: () => {}, 'aria-label': 'Views', tabs, ...props })),
)

describe('Tabs', () => {
  it('is a tablist with one Tab stop', () => {
    const out = html({})
    expect(out).toContain('role="tablist"')
    expect(out).toContain('class="tabs"')
    expect(out.match(/role="tab"/g)).toHaveLength(3)
    expect(out.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(out.match(/tabindex="-1"/g)).toHaveLength(2)
    expect(out).toContain('<span class="tabs-count">2</span>')
    expect(out).toContain('href="/b"')
    expect(out).toContain('disabled=""')
  })

  it('as pressed buttons is a group, and a chosen link is the page', () => {
    const out = html({ semantics: 'pressed', value: 'b' })
    expect(out).toContain('role="group"')
    expect(out).toContain('aria-current="page"')
    expect(out).not.toContain('role="tab"')
  })
})
