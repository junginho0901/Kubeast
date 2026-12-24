import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${o.shown}/${o.total}` : key) }) }))

import SuggestInput from './SuggestInput'
import { SUGGEST_ROWS } from './ui/SuggestInput'
import { SuggestList, SuggestOption } from './ui/SuggestList'

type El = { type: unknown; props: Record<string, any> }

function box(suggestions: Parameters<typeof SuggestInput>[0]['suggestions'], start = '') {
  const state = { value: start, keys: [] as string[] }
  const draw = () => fakeRender(() => SuggestInput({
    value: state.value, onChange: (v) => { state.value = v }, suggestions,
    onKeyDown: (e) => { state.keys.push(e.key) },
  }))
  const input = () => elementsOf(draw(), (_p, type) => type === 'input')[0] as El
  const options = () => elementsOf(draw(), (_p, type) => type === SuggestOption) as El[]
  const press = (key: string, more: object = {}) => {
    const e = { key, ...more, preventDefault: vi.fn(), stopPropagation: vi.fn() }
    input().props.onKeyDown(e)
    return e
  }
  const type = (text: string) => input().props.onChange({ target: { value: text } })
  return { state, draw, input, options, press, type, shown: () => options().map((o) => o.props.id && textsOf(o)[0]) }
}

afterEach(() => fakeUnmount())

describe('a text box with suggestions', () => {
  it('is a combobox that lists what holds the typed text, and keeps any text as its value', () => {
    const b = box(['alpha', 'beta', 'gamma'])
    expect(b.input().props).toMatchObject({ role: 'combobox', 'aria-expanded': false, 'aria-autocomplete': 'list', autoComplete: 'off' })
    expect(b.options()).toHaveLength(0)
    b.type('A')
    expect(b.shown()).toEqual(['alpha', 'beta', 'gamma'])
    b.type('mm')
    expect(b.shown()).toEqual(['gamma'])
    b.type('not listed')
    expect(b.input().props['aria-expanded']).toBe(false)
    expect(b.state.value).toBe('not listed')
  })

  it('walks the list with the arrows and takes the highlighted one with Enter', () => {
    const b = box(['alpha', 'beta'])
    b.press('ArrowDown')
    expect(b.input().props['aria-expanded']).toBe(true)
    b.press('ArrowUp')
    expect(b.input().props['aria-activedescendant']).toBe(b.options()[1].props.id)
    b.press('ArrowDown')
    expect(b.input().props['aria-activedescendant']).toBe(b.options()[0].props.id)
    const e = b.press('Enter')
    expect(e.preventDefault).toHaveBeenCalled()
    expect(e.stopPropagation).toHaveBeenCalled()
    expect(b.state.value).toBe('alpha')
    expect(b.options()).toHaveLength(0)
    expect(b.state.keys, 'the field does not get the Enter that picked').toEqual([])
  })

  it('leaves Enter to the field with nothing highlighted or while a word is composed', () => {
    const b = box(['alpha'])
    b.type('al')
    b.press('Enter')
    b.press('ArrowDown')
    b.press('Enter', { nativeEvent: { isComposing: true } })
    expect(b.state.value).toBe('al')
    expect(b.state.keys).toEqual(['Enter', 'Enter'])
  })

  it('gives its list no more height than the room left where it is drawn', () => {
    // a box whose scroll box ends 80 px under it: 72 px of list, not the 96 px a window's list is given
    vi.stubGlobal('window', { innerHeight: 800 })
    vi.stubGlobal('getComputedStyle', () => ({ overflowY: 'auto' }))
    const scroller = { parentElement: null, getBoundingClientRect: () => ({ top: 0, bottom: 140 }) }
    const b = box(['alpha'])
    const at = b.draw()
    const [outer] = elementsOf(at, (p) => p.ref !== undefined && String(p.className).startsWith('relative')) as El[]
    const [ul] = elementsOf(at, (_p, type) => type === SuggestList) as El[]
    ;(outer as any).ref.current = { parentElement: scroller, getBoundingClientRect: () => ({ top: 20, bottom: 60 }) }
    ;(ul as any).ref.current = { scrollHeight: 260, children: [] }
    b.type('al')
    b.draw()
    expect((elementsOf(b.draw(), (_p, type) => type === SuggestList)[0] as El).props.style).toEqual({ maxHeight: 72 })
    vi.unstubAllGlobals()
  })

  it('closes the list with an Enter it leaves to the field', () => {
    const b = box(['alpha'])
    b.type('al')
    b.press('Enter')
    expect(b.input().props['aria-expanded']).toBe(false)
    expect(b.state.keys).toEqual(['Enter'])
  })

  it('keeps Escape to itself while it lists and passes it on otherwise, and lets Tab go', () => {
    const b = box(['alpha'])
    b.type('a')
    expect(b.press('Tab').preventDefault).not.toHaveBeenCalled()
    const first = b.press('Escape')
    expect(first.stopPropagation).toHaveBeenCalled()
    expect(first.preventDefault).toHaveBeenCalled()
    expect(b.options()).toHaveLength(0)
    const second = b.press('Escape')
    expect(second.stopPropagation).not.toHaveBeenCalled()
    expect(b.state.keys).toEqual(['Tab', 'Escape'])
    expect(b.state.value).toBe('a')
  })

  it('fills from a click and closes on blur', () => {
    const b = box([{ value: 'web', note: '12' }])
    b.input().props.onClick({})
    b.options()[0].props.onClick()
    expect(b.state.value).toBe('web')
    b.type('')
    expect(b.options()).toHaveLength(1)
    b.input().props.onBlur({})
    expect(b.options()).toHaveLength(0)
  })

  it('draws no more rows than its cap and says that the list was cut', () => {
    const b = box(Array.from({ length: SUGGEST_ROWS + 5 }, (_, i) => `n${i}`))
    b.type('n')
    expect(b.options()).toHaveLength(SUGGEST_ROWS)
    const cut = elementsOf(b.draw(), (p) => p['data-testid'] === 'suggestions-cut')
    expect(textsOf(cut[0]).join('')).toBe(`common.suggestionsCut ${SUGGEST_ROWS}/${SUGGEST_ROWS + 5}`)
  })
})
