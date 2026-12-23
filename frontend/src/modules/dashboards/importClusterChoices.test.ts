import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const state = vi.hoisted(() => ({ cluster: 'c2', list: [] as { id: string; display_name: string }[] }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: state.list }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: state.cluster }) }))
vi.mock('./strings', () => ({}))

import DashboardImportPage from './DashboardImportPage'
import { FieldSelect } from './edit/controls'
import { Field } from './edit/fields'

// The import screen's cluster is a dropdown, closed on the screen: what it starts on and what a person can pick are
// read from the dropdown's own value and options.

type El = { type: unknown; props: Record<string, unknown> }
const select = () => {
  const tree = fakeRender(() => DashboardImportPage())
  const fields = elementsOf(tree, (_p, type) => type === Field) as El[]
  const found = fields.flatMap((x) => (typeof x.props.children === 'function' ? elementsOf((x.props.children as (ids: object) => unknown)({}), (_p, type) => type === FieldSelect) : [])) as El[]
  return found.find((s) => s.props.testId === 'import-cluster') as El
}
const values = (s: El) => (s.props.options as { value: string }[]).map((o) => o.value)
const clusters = [{ id: 'c1', display_name: 'One' }, { id: 'c2', display_name: '' }]

afterEach(() => fakeUnmount())

describe("the import screen's cluster dropdown", () => {
  it("starts on the console's cluster, with every cluster of the list and 'every cluster' to pick", () => {
    state.cluster = 'c2'
    state.list = clusters
    const s = select()
    expect(s.props.value).toBe('c2')
    expect(values(s)).toEqual(['*', 'c1', 'c2'])
  })

  it("starts on 'every cluster' while the console has none, and on its cluster before the list answers", () => {
    state.cluster = ''
    state.list = clusters
    expect(select().props.value).toBe('*')
    fakeUnmount()
    state.cluster = 'c1'
    state.list = []
    expect(select().props.value).toBe('c1')
  })

  it("starts on 'every cluster' when the console's cluster is not in the list", () => {
    state.cluster = 'gone'
    state.list = clusters
    expect(select().props.value).toBe('*')
  })
})
