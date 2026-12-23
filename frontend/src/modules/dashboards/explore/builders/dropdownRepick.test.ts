import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key }),
}))

import { pickOption } from '@/components/dropdownPick'
import type { CompletionSource } from '../source'
import TempoBuilderPanel from './TempoBuilderPanel'

afterEach(fakeUnmount)

// The builders start from empty fields and cannot read the query in the Code box, so the first change they report
// replaces it. A native select reports none when the value it has is picked again; the dropdown that took its place
// must not either, or choosing "Any status" again blanks a query that was typed by hand.
const TYPED = '{ resource.service.name = "api" }'

type Dropdown = { value: string; onChange: (v: string) => void }
const dropdown = (tree: unknown, label: string) =>
  elementsOf(tree, (p) => p.ariaLabel === label)[0]!.props as unknown as Dropdown

describe('the Tempo builder after its Status is picked again', () => {
  const draw = (onChange: (text: string) => void) =>
    fakeRender(() => TempoBuilderPanel({ source: {} as CompletionSource, value: TYPED, onChange, onRun: () => undefined, attempted: 0 }))

  it('reports nothing for the status it already has, so the typed query stays', () => {
    const onChange = vi.fn()
    const status = dropdown(draw(onChange), 'dashboards.explore.tools.status')
    expect(status.value).toBe('')
    pickOption(status.value, '', status.onChange)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('reports the query of the fields for another status', () => {
    const onChange = vi.fn()
    const status = dropdown(draw(onChange), 'dashboards.explore.tools.status')
    pickOption(status.value, 'error', status.onChange)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0]).toContain('error')
  })
})
