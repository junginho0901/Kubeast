import { afterEach, describe, expect, it, vi } from 'vitest'

// The tabs' key rule, and the marks of a host map that must read over every cell colour.

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}))

import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import HostMapPanel from './panels/HostMapPanel'
import { tabTarget } from './panels/roving'

afterEach(() => fakeUnmount())

describe('the tabs by keyboard', () => {
  it('go round with left and right and to the ends with Home and End', () => {
    expect(tabTarget('ArrowRight', 2, 3)).toBe(0)
    expect(tabTarget('ArrowLeft', 0, 3)).toBe(2)
    expect(tabTarget('Home', 2, 3)).toBe(0)
    expect(tabTarget('End', 0, 3)).toBe(2)
    expect(tabTarget('ArrowDown', 0, 3)).toBeNull()
  })
})

describe('a host map', () => {
  it('draws its warning and critical marks with the edge of the ground', () => {
    const panel = { kind: 'hostmap', fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok', value: null }, { color: 'state-crit', value: 5 }] } } }
    const result = { frames: [{ refId: 'A', name: 'a', labels: {}, times: [1], values: [9] }], moreSeries: 0, logs: [], logsTruncated: false }
    const tree = fakeRender(() => HostMapPanel({ panel, title: '', result, fromMs: 0, toMs: 1000, tableView: false } as never))
    const marks = elementsOf(tree, (_p, type) => type === 'text') as { props: Record<string, unknown> }[]
    expect(marks).toHaveLength(1)
    expect(marks[0].props.style).toMatchObject({ fill: 'var(--color-ink)', stroke: 'var(--color-slate-900)', paintOrder: 'stroke' })
  })
})
