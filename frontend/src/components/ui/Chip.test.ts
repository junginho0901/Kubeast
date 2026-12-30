import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import { Chip, ChipGroup } from './Chip'

const html = renderToStaticMarkup

describe('Chip', () => {
  it('says its choice by what it is', () => {
    expect(html(createElement(Chip, { selected: true, size: 'tiny' }, 'Pods'))).toBe('<button type="button" aria-pressed="true" class="chip chip-small"><span class="chip-label">Pods</span></button>')
    expect(html(createElement(Chip, { selection: 'checkbox', selected: false, some: true }, 'Apps'))).toContain('role="checkbox" aria-checked="mixed" data-some="true"')
    expect(html(createElement(Chip, { selection: 'radio', selected: true }, '1h'))).toContain('role="radio" aria-checked="true"')
    expect(html(createElement(Chip, {}, 'Go'))).not.toContain('aria-pressed')
  })

  it('has a named button that removes it, and groups', () => {
    const out = html(createElement(ChipGroup, { 'aria-label': 'Tags' }, createElement(Chip, { onRemove: () => {}, removeLabel: 'Remove a' }, 'a')))
    expect(out).toContain('role="group"')
    expect(out).toContain('<span class="chip"><span class="chip-label">a</span><button type="button" aria-label="Remove a" class="chip-remove">')
  })

  it('keeps the same elements from no choice to the first', () => {
    const keys = (selected: boolean) => {
      const group = ChipGroup({ selection: 'radio', children: [createElement(Chip, { key: 'a', selection: 'radio', selected }, 'a'), createElement(Chip, { key: 'b', selection: 'radio', selected: false }, 'b')] })
      return (group.props.children as { key: string }[]).map((c) => c.key)
    }
    expect(keys(true)).toEqual(keys(false))
  })

  it('may show its choice as a soft fill and a line', () => {
    expect(html(createElement(Chip, { selected: true, look: 'outlineWeak' }, 'a'))).toContain('data-look="outlineWeak"')
    expect(html(createElement(Chip, { selected: true }, 'a'))).not.toContain('data-look')
  })

  it('takes no press while loading', () => {
    const onClick = vi.fn()
    const el = Chip({ loading: true, onClick, children: 'a' })
    el.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
    expect(onClick).not.toHaveBeenCalled()
  })
})
