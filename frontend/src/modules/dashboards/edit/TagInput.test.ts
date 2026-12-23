import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import TagInput from './TagInput'

// A tag ends with Enter or a comma, except the Enter that ends an IME composition (the last syllable of a Korean word).

type El = { type: unknown; props: Record<string, unknown> }
const onChange = vi.fn()
const input = () => (elementsOf(fakeRender(() => TagInput({ value: 'a', onChange, testId: 't' })), (p) => p['data-testid'] === 't-input') as El[])[0]
const key = (init: object) => ({ key: 'Enter', keyCode: 13, nativeEvent: { isComposing: false }, preventDefault: vi.fn(), ...init })
const type = (text: string) => (input().props.onChange as (e: unknown) => void)({ target: { value: text } })
const press = (e: object) => (input().props.onKeyDown as (e: unknown) => void)(e)

afterEach(() => { fakeUnmount(); onChange.mockReset() })

describe('the tag input', () => {
  it('adds the word on Enter and on a comma', () => {
    type('b')
    press(key({}))
    expect(onChange).toHaveBeenLastCalledWith('a, b')
    type('c')
    press(key({ key: ',' }))
    expect(onChange).toHaveBeenLastCalledWith('a, c')
  })

  it('waits while the word is still being composed', () => {
    type('ㅎ')
    press(key({ nativeEvent: { isComposing: true } }))
    press(key({ keyCode: 229 }))
    expect(onChange).not.toHaveBeenCalled()
  })
})
