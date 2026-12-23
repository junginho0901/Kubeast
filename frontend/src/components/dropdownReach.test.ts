import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }),
}))
vi.mock('@/hooks/useDismiss', () => ({ useDismiss: () => undefined }))

import CustomDropdown from './CustomDropdown'
import { showOption } from './dropdownPick'

afterEach(fakeUnmount)

// The arrow keys bring the option they reach into view (the list, a window's scroll box and the page move as little as
// they must), and a field with a visible label is named by that label and the value it shows.

describe('the option an arrow key reaches', () => {
  it('takes the focus without a jump, then is brought into view by the nearest edge', () => {
    const calls: string[] = []
    showOption({
      focus: (o) => calls.push(`focus ${JSON.stringify(o)}`),
      scrollIntoView: (o) => calls.push(`scroll ${JSON.stringify(o)}`),
    })
    expect(calls).toEqual(['focus {"preventScroll":true}', 'scroll {"block":"nearest"}'])
  })

  it('works where a node has no scrollIntoView', () => {
    const focus = vi.fn()
    showOption({ focus })
    expect(focus).toHaveBeenCalledTimes(1)
  })
})

describe('the name of a trigger with a visible label', () => {
  const draw = (extra: Record<string, unknown>) => fakeRender(() => CustomDropdown({ options: [{ value: 'a', label: 'Alpha' }], value: 'a', onChange: () => undefined, testId: 'dd', ...extra } as never))
  const trigger = (tree: unknown) => elementsOf(tree, (p) => p['data-testid'] === 'dd')[0].props
  const label = (tree: unknown) => elementsOf(tree, (p) => p.htmlFor !== undefined)[0].props

  it('is the label and the value it shows: labelledby names the label and the trigger itself', () => {
    const tree = draw({ label: 'Team' })
    expect(trigger(tree)['aria-labelledby']).toBe(`${label(tree).id} ${trigger(tree).id}`)
  })

  it('leaves it to the caller\'s ariaLabel when one is given, and to the shown text when there is no label', () => {
    expect(trigger(draw({ label: 'Team', ariaLabel: 'Team' }))['aria-labelledby']).toBeUndefined()
    expect(trigger(draw({}))['aria-labelledby']).toBeUndefined()
  })
})
