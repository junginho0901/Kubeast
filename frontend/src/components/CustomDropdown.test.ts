import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }),
}))
vi.mock('@/hooks/useDismiss', () => ({ useDismiss: () => undefined }))

import CustomDropdown from './CustomDropdown'
import { nextOptionIndex, scrollTopToShow } from './dropdownPick'

afterEach(fakeUnmount)

type Props = Record<string, unknown>
const OPTIONS = [
  { value: '', label: 'Any status', testId: 'opt-any' },
  { value: 'ok', label: 'ok', testId: 'opt-ok' },
  { value: 'error', label: 'error', testId: 'opt-error', disabled: true },
]

const draw = (value: string, onChange: (v: string) => void, extra: Props = {}) =>
  fakeRender(() => CustomDropdown({ options: OPTIONS, value, onChange, ariaLabel: 'Status', testId: 'dd', ...extra } as never))
const one = (tree: unknown, match: (p: Props) => boolean) => elementsOf(tree, (p) => match(p))[0]?.props
const trigger = (tree: unknown) => one(tree, (p) => p['data-testid'] === 'dd')!
const option = (tree: unknown, id: string) => one(tree, (p) => p['data-testid'] === id)!
const open = (onChange: (v: string) => void, value = '', extra: Props = {}) => {
  draw(value, onChange, extra)
  ;(trigger(draw(value, onChange, extra)).onClick as () => void)()
  return draw(value, onChange, extra)
}

describe('an option picked in the list', () => {
  it('is no change when it is the value the field already has, as in a native select', () => {
    const onChange = vi.fn()
    const tree = open(onChange, '')
    ;(option(tree, 'opt-any').onClick as () => void)()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('is a change when it is another value, once', () => {
    const onChange = vi.fn()
    const tree = open(onChange, '')
    ;(option(tree, 'opt-ok').onClick as () => void)()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('ok')
  })

  it('is never a change when the option is disabled', () => {
    const onChange = vi.fn()
    const tree = open(onChange, '')
    ;(option(tree, 'opt-error').onClick as () => void)()
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('what a screen reader is told', () => {
  it('names the button with its label and the value it shows, and says it opens a listbox', () => {
    const t = trigger(draw('ok', () => undefined))
    expect(t['aria-haspopup']).toBe('listbox')
    expect(t['aria-label']).toBe('Status: ok')
    expect(t['aria-expanded']).toBe(false)
  })

  it('leaves the name to the shown text when no label is given', () => {
    expect(trigger(draw('ok', () => undefined, { ariaLabel: undefined }))['aria-label']).toBeUndefined()
  })

  it('draws the open list as a listbox of options that say which is selected and which cannot be picked', () => {
    const tree = open(() => undefined, 'ok')
    const list = one(tree, (p) => p.role === 'listbox')!
    expect(list['aria-labelledby']).toBe(trigger(tree).id)
    expect(trigger(tree)['aria-controls']).toBe(list.id)
    expect(option(tree, 'opt-ok')).toMatchObject({ role: 'option', 'aria-selected': true })
    expect(option(tree, 'opt-any')).toMatchObject({ role: 'option', 'aria-selected': false })
    expect(option(tree, 'opt-error')['aria-disabled']).toBe(true)
  })

  it('names the listbox by the trigger of every caller, also one with no label and no id of its own', () => {
    const tree = open(() => undefined, 'ok', { ariaLabel: undefined })
    const t = trigger(tree)
    expect(typeof t.id).toBe('string')
    expect(one(tree, (p) => p.role === 'listbox')!['aria-labelledby']).toBe(t.id)
  })

  it('names the listbox by the caller\'s own trigger id when it gives one', () => {
    const tree = open(() => undefined, 'ok', { id: 'mine' })
    expect(trigger(tree).id).toBe('mine')
    expect(one(tree, (p) => p.role === 'listbox')!['aria-labelledby']).toBe('mine')
  })

  it('names the listbox by the visible label when there is one, and ties that label to the trigger', () => {
    const tree = open(() => undefined, 'ok', { label: 'Team', ariaLabel: undefined })
    const label = one(tree, (p) => p.htmlFor !== undefined)!
    expect(label.htmlFor).toBe(trigger(tree).id)
    expect(one(tree, (p) => p.role === 'listbox')!['aria-labelledby']).toBe(label.id)
  })

  it('says "Select…" through the translations when no option has the value', () => {
    const label = (tree: unknown) => (one(tree, (p) => p['data-testid'] === 'dd')!.children as unknown[])
    expect(JSON.stringify(label(draw('nope', () => undefined)))).toContain('Select…')
    expect(JSON.stringify(label(draw('nope', () => undefined, { placeholder: 'Pick one' })))).toContain('Pick one')
  })
})

describe('the option the arrow keys reach', () => {
  const box = (scrollTop: number) => ({ scrollTop, clientHeight: 100 })
  const item = (offsetTop: number) => ({ offsetTop, offsetHeight: 40 })

  it('leaves the scroll box where it is when the option is whole inside it', () => {
    expect(scrollTopToShow(box(50), item(60))).toBe(50)
  })

  it('moves up to the option when it is above the box', () => {
    expect(scrollTopToShow(box(50), item(20))).toBe(20)
  })

  it('moves down just far enough when the option is below the box, so its ring is not cut', () => {
    expect(scrollTopToShow(box(0), item(80))).toBe(20)
  })
})

describe('the keys in the open list', () => {
  it('Arrow keys step one option and stop at the ends', () => {
    expect(nextOptionIndex('ArrowDown', 0, 3)).toBe(1)
    expect(nextOptionIndex('ArrowDown', 2, 3)).toBe(2)
    expect(nextOptionIndex('ArrowUp', 2, 3)).toBe(1)
    expect(nextOptionIndex('ArrowUp', 0, 3)).toBe(0)
  })

  it('Home and End go to the first and the last option', () => {
    expect(nextOptionIndex('Home', 2, 3)).toBe(0)
    expect(nextOptionIndex('End', 0, 3)).toBe(2)
  })

  it('with the focus on none, ArrowDown takes the first and ArrowUp the last', () => {
    expect(nextOptionIndex('ArrowDown', -1, 3)).toBe(0)
    expect(nextOptionIndex('ArrowUp', -1, 3)).toBe(2)
  })

  it('other keys and an empty list move nothing', () => {
    expect(nextOptionIndex('a', 1, 3)).toBe(-1)
    expect(nextOptionIndex('Enter', 1, 3)).toBe(-1)
    expect(nextOptionIndex('ArrowDown', -1, 0)).toBe(-1)
  })
})
