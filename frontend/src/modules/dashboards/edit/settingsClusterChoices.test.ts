import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { blankDashboard, settingsForm } from './draft'
import { FieldSelect } from './controls'
import { Field } from './fields'
import SettingsEditor from './SettingsEditor'

// A closed dropdown draws no list, so what a person can pick is read from the dropdown's own options: the owner picks
// any cluster of the list and "every cluster", a dashboard on a cluster the list lacks keeps it as a choice, and
// anyone else has no dropdown at all.

type El = { type: unknown; props: Record<string, unknown> }
const form = settingsForm({ ...blankDashboard('c1'), metadata: { name: 'web', title: 'Web', scope: { cluster: 'c1' } } }, 'shared')
const clusters = [{ id: 'c1', name: 'Cluster one' }, { id: 'c2', name: 'Cluster two' }]

// the dropdowns of the settings, with the controls the fields hand over as functions of their ids
function dropdowns(ownsIt: boolean, f = form): El[] {
  const tree = fakeRender(() => SettingsEditor({ form: f, problems: [], onChange: vi.fn(), isNew: false, ownsIt, clusters }))
  const fields = elementsOf(tree, (_p, type) => type === Field) as El[]
  return fields.flatMap((x) => (typeof x.props.children === 'function' ? elementsOf((x.props.children as (ids: object) => unknown)({}), (_p, type) => type === FieldSelect) : [])) as El[]
}
const clusterSelect = (ownsIt: boolean, f = form) => dropdowns(ownsIt, f).find((d) => d.props.testId === 'settings-cluster')

afterEach(() => fakeUnmount())

describe('the settings cluster dropdown', () => {
  it("offers every cluster of the list and 'every cluster' to the owner, with this one chosen", () => {
    const select = clusterSelect(true)!
    expect((select.props.options as { value: string }[]).map((o) => o.value)).toEqual(['*', 'c1', 'c2'])
    expect(select.props.value).toBe('c1')
  })

  it('keeps a cluster the list does not hold as a choice', () => {
    const select = clusterSelect(true, { ...form, cluster: 'gone' })!
    expect((select.props.options as { value: string }[]).map((o) => o.value)).toEqual(['*', 'c1', 'c2', 'gone'])
  })

  it('is not there for anyone else', () => {
    expect(clusterSelect(false)).toBeUndefined()
  })
})
