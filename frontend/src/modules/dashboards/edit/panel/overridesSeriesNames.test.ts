import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import type { Panel } from '../../model'
import { panelForm } from '../draft'
import OverridesEditor from './OverridesEditor'

// GR-G2: the "Fill down to" box offers the series the preview read, with the names the overrides hold, minus the row's own.

type El = { type: unknown; props: Record<string, unknown> }
const form = panelForm({
  kind: 'timeseries', queries: [],
  overrides: [{ matcher: { kind: 'byName', value: 'upper' }, set: { 'custom.fillBelowTo': 'lower' } }],
} as Panel)

afterEach(() => fakeUnmount())

describe('the fill-down-to suggestions', () => {
  it('hold the preview series and the override names, not the row itself', () => {
    const tree = fakeRender(() => OverridesEditor({ form, update: () => {}, problem: () => undefined, seriesNames: ['cpu', 'upper', 'mem'] }))
    const fields = elementsOf(tree, (p) => p.label === 'dashboards.edit.ov.fillBelowTo') as El[]
    expect(fields).toHaveLength(1)
    const inner = (fields[0].props.children as (ids: object) => unknown)({})
    const [input] = elementsOf(inner, (p) => p['data-testid'] === 'panel-override-fillbelow') as El[]
    expect(input.props.suggestions).toEqual(['cpu', 'mem'])
    expect(input.props.value).toBe('lower')
  })
  it('still offer the override names when the preview has read nothing', () => {
    const f = { ...form, overrides: [...form.overrides, { ...form.overrides[0], kind: 'byName', value: 'base', fillBelowTo: '' }] }
    const tree = fakeRender(() => OverridesEditor({ form: f, update: () => {}, problem: () => undefined }))
    const fields = elementsOf(tree, (p) => p.label === 'dashboards.edit.ov.fillBelowTo') as El[]
    const inner = (fields[0].props.children as (ids: object) => unknown)({})
    const [input] = elementsOf(inner, (p) => p['data-testid'] === 'panel-override-fillbelow') as El[]
    expect(input.props.suggestions).toEqual(['base'])
  })
})
