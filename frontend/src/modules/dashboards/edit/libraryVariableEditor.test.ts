import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const source = vi.hoisted(() => ({
  labelNames: vi.fn(async () => ({ items: ['namespace'], truncated: false })),
  labelValues: vi.fn(async () => ({ items: ['a'], truncated: false })),
  metrics: vi.fn(async () => ({ items: [], truncated: false })),
}))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('./panel/useSources', () => ({ useBuilderSources: () => ({ source, completion: {} }) }))
vi.mock('@/services/api/client', () => ({ client: {} }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ metrics: { state: 'unknown', choices: [] } }) }))

import type { Variable } from '../model'
import { Field } from './fields'
import VariableEditor from './VariableEditor'
import VariableAiDraft from '../ai/VariableAiDraft'
import type { LibraryVariableEnvelope } from '../libraryVariables'

// The editor of a linked variable: a name or hide change is applied with the definition as it came, a change of the
// definition is saved to the library variable and not with the dashboard.

type El = { type: unknown; props: Record<string, unknown> }
const everywhere = (tree: unknown): El[] => {
  const fields = elementsOf(tree, (_p, type) => type === Field) as El[]
  return [...elementsOf(tree, () => true), ...fields.flatMap((f) => (typeof f.props.children === 'function' ? elementsOf((f.props.children as (ids: object) => unknown)({}), () => true) : []))] as El[]
}
// the footer is a property of the dialog, not a child
const all = (tree: unknown): El[] => {
  const found = everywhere(tree)
  return [...found, ...found.flatMap((e) => (e.props.footer ? everywhere(e.props.footer) : []))]
}
const variable: Variable = { name: 'ns', kind: 'query', query: { fn: 'label_values', label: 'namespace', expr: 'up{job="x"}' }, libraryVariable: { id: 'lib1', name: 'ns', version: 2, uses: 3 } } as Variable
const onApply = vi.fn()
const save = vi.fn(async (_d: Variable): Promise<LibraryVariableEnvelope | null> => null)
const draw = () => fakeRender(() => VariableEditor({ variable, otherNames: [], cluster: 'c1', library: true, linked: { ready: true, gone: false, save }, onApply, onClose: vi.fn() }))
const find = (testId: string) => all(draw()).find((e) => e.props['data-testid'] === testId || e.props.testId === testId)
const type = (testId: string, value: string) => (find(testId)!.props.onChange as (e: unknown) => void)({ target: { value } })
const press = async (testId: string) => { (find(testId)!.props.onClick as () => void)(); await new Promise((r) => setTimeout(r, 0)) }

beforeEach(() => {
  fakeUnmount()
  onApply.mockClear()
  save.mockClear()
})

describe('the editor of a linked variable', () => {
  it('applies a new name with the definition as it came', async () => {
    type('variable-name', 'space')
    expect(find('variable-editor-save-library')).toBeUndefined()
    await press('variable-editor-apply')
    expect(onApply).toHaveBeenCalledWith({ ...variable, name: 'space' })
    expect(save).not.toHaveBeenCalled()
  })

  it('saves a changed definition to the library variable, and applies nothing where the person says no', async () => {
    type('variable-expr', 'up{job="y"}')
    expect(find('variable-editor-apply')).toBeUndefined()
    await press('variable-editor-save-library')
    expect(save.mock.calls[0][0]).toMatchObject({ kind: 'query', query: { expr: 'up{job="y"}' } })
    expect(save.mock.calls[0][0]).not.toHaveProperty('libraryVariable')
    expect(save.mock.calls[0][0]).not.toHaveProperty('name')
    expect(onApply).not.toHaveBeenCalled()
  })

  it('takes the saved definition and the new version', async () => {
    save.mockResolvedValueOnce({ id: 'lib1', name: 'ns', version: 3, uses: 3, folder: '', cluster: 'c1', visibility: 'shared', owner_user_id: '', variable: { name: 'ns', kind: 'query', query: { fn: 'label_values', label: 'namespace', expr: 'up{job="y"}' } } })
    type('variable-expr', 'up{job="y"}')
    await press('variable-editor-save-library')
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ name: 'ns', query: expect.objectContaining({ expr: 'up{job="y"}' }), libraryVariable: { id: 'lib1', name: 'ns', version: 3, uses: 3 } }))
  })

  it('keeps nothing of the draft that the saved answer does not hold', async () => {
    fakeUnmount()
    const full = { ...variable, label: 'Space', regex: '/^prod/', multi: true, current: { text: 'a', value: 'a' } } as Variable
    const out = vi.fn()
    const kept = vi.fn(async (): Promise<LibraryVariableEnvelope> => ({ id: 'lib1', name: 'ns', version: 3, uses: 3, folder: '', cluster: 'c1', visibility: 'shared', owner_user_id: '', variable: { name: 'ns', kind: 'query', query: { fn: 'label_values', label: 'namespace' } } }))
    const open = () => all(fakeRender(() => VariableEditor({ variable: full, otherNames: [], cluster: 'c1', library: true, linked: { ready: true, gone: false, save: kept }, onApply: out, onClose: vi.fn() })))
    const at = (id: string) => open().find((e) => e.props['data-testid'] === id || e.props.testId === id)!
    ;(at('variable-expr').props.onChange as (e: unknown) => void)({ target: { value: '' } })
    ;(at('variable-editor-save-library').props.onClick as () => void)()
    await new Promise((r) => setTimeout(r, 0))
    const applied = out.mock.calls[0][0]
    for (const key of ['regex', 'multi', 'label']) expect(applied).not.toHaveProperty(key)
    expect(applied).toMatchObject({ name: 'ns', current: full.current, libraryVariable: { version: 3 } })
  })

  it('saves nothing to a library variable the person may not change, and says why', () => {
    fakeUnmount()
    const open = () => all(fakeRender(() => VariableEditor({ variable, otherNames: [], cluster: 'c1', library: true, linked: { ready: false, closed: 'libraryNoWrite', gone: false, save }, onApply, onClose: vi.fn() })))
    const at = (id: string) => open().find((e) => e.props['data-testid'] === id || e.props.testId === id)!
    ;(at('variable-expr').props.onChange as (e: unknown) => void)({ target: { value: 'up{job="y"}' } })
    expect(at('variable-editor-save-library').props.disabled).toBe(true)
    expect(at('variable-editor-view-only').props.children).toBe('dashboards.viewOnly.libraryNoWrite')
  })

  it('offers no AI draft for a linked variable, which would change the kind of the shared one', () => {
    expect(all(draw()).some((e) => e.type === VariableAiDraft)).toBe(false)
  })

  it('takes another day of a linked date variable with the dashboard, not to the library', () => {
    fakeUnmount()
    const day = { name: 'day', kind: 'date', libraryVariable: { id: 'lib1', name: 'day', version: 2 } } as Variable
    const out = vi.fn()
    const open = () => all(fakeRender(() => VariableEditor({ variable: day, otherNames: [], cluster: 'c1', library: true, linked: { ready: true, gone: false, save }, onApply: out, onClose: vi.fn() })))
    const at = (id: string) => open().find((e) => e.props['data-testid'] === id || e.props.testId === id)
    ;(at('variable-date-day')!.props.onChange as (v: string) => void)('2026-12-01')
    expect(at('variable-editor-save-library')).toBeUndefined()
    ;(at('variable-editor-apply')!.props.onClick as () => void)()
    expect(out.mock.calls[0][0]).toMatchObject({ current: { value: '2026-12-01' }, libraryVariable: { id: 'lib1' } })
  })
})
