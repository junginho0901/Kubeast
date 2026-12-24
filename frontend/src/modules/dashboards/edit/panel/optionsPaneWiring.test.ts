import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import type { Panel } from '../../model'
import { panelForm } from '../draft'
import OptionsPane from './OptionsPane'
import OverridesEditor from './OverridesEditor'

// GR-G2: the names the preview's series are drawn under reach the overrides editor (not the raw series names of the kind options).

type El = { type: unknown; props: Record<string, unknown> }
const form = panelForm({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } as Panel)
afterEach(() => fakeUnmount())

describe('OptionsPane', () => {
  it('hands the overrides editor the display names, not the series names', () => {
    const tree = fakeRender(() => OptionsPane({
      form, update: () => {}, problem: () => undefined, autoTitle: '', autoUnit: null, autoRange: null,
      place: { section: '', x: '', y: '', w: '', h: '' } as never, setPlace: () => {}, placeNumbers: false, sections: [],
      seriesNames: ['up{pod="a"}'], displayNames: ['a'],
    }))
    const groups = elementsOf(tree, (p) => p['data-testid'] === 'panel-group-overrides') as El[]
    const find = (node: unknown): El | null => {
      if (Array.isArray(node)) return node.map(find).find(Boolean) ?? null
      if (!node || typeof node !== 'object') return null
      const e = node as El
      return e.type === OverridesEditor ? e : find((e.props as { children?: unknown } | undefined)?.children)
    }
    const editor = find(groups[0].props.children)
    expect(editor?.props.seriesNames).toEqual(['a'])
  })
})
