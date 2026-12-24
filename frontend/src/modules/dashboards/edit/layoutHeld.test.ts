import { afterEach, describe, expect, it, vi } from 'vitest'

// A panel held by the keyboard when the layout changes from outside (Undo) is let go: putting it down must not write
// the layout it was picked up from.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))

import { createElement } from 'react'

import { mount, type Mounted } from '../renderTest'
import LayoutEditor from './LayoutEditor'

let mounted: Mounted | null = null

afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const panels = { p: { title: 'P' }, x: { title: 'X' } }
const at = (panel: string, x: number) => ({ panel, x, y: 0, w: 12, h: 8 })

describe('a held panel and a layout changed from outside', () => {
  it('does not write the old layout when it is put down', async () => {
    const onLayout = vi.fn()
    const draw = (items: ReturnType<typeof at>[]) => createElement(LayoutEditor, { layout: { items }, panels, onLayout, onEdit: () => {}, onDuplicate: () => {}, onDelete: () => {} } as never)
    mounted = await mount(draw([at('p', 0)]))
    const move = () => mounted!.findAll((n) => n.attributes?.['data-testid'] === 'layout-move')[0]
    const press = async () => {
      const onClick = mounted!.props(move()).onClick as (e: unknown) => void
      const { act } = await import('react')
      await act(async () => { onClick({ detail: 0, preventDefault() {}, stopPropagation() {} }) })
    }
    await press()
    await mounted.render(draw([at('p', 0), at('x', 12)]))
    await press()
    await press()
    for (const [written] of onLayout.mock.calls) expect(written.items.map((i: { panel: string }) => i.panel)).toContain('x')
    expect(onLayout).not.toHaveBeenCalled()
  })

  it('lets go of a panel dragged by the mouse too', async () => {
    const onLayout = vi.fn()
    const draw = (items: ReturnType<typeof at>[]) => createElement(LayoutEditor, { layout: { items }, panels, onLayout, onEdit: () => {}, onDuplicate: () => {}, onDelete: () => {} } as never)
    mounted = await mount(draw([at('p', 0)]))
    const move = () => mounted!.findAll((n) => n.attributes?.['data-testid'] === 'layout-move')[0]
    const fire = async (name: string, e: object) => {
      const { act } = await import('react')
      await act(async () => { (mounted!.props(move())[name] as (e: unknown) => void)(e) })
    }
    await fire('onPointerDown', { button: 0, clientX: 0, clientY: 0, pointerId: 1, preventDefault() {}, currentTarget: {} })
    await fire('onPointerMove', { clientX: 600, clientY: 300 })
    await mounted.render(draw([at('p', 0), at('x', 12)]))
    await fire('onPointerUp', {})
    expect(onLayout).not.toHaveBeenCalled()
  })
})
