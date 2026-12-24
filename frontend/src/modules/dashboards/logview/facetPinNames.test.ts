import { describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, d?: unknown) => (typeof d === 'string' ? d : key) }),
}))

import { Facets } from './FacetBar'

describe('the pin buttons of the filter list', () => {
  it('are told apart by the label and the value they pin', () => {
    const pins = { values: [], labels: [], failure: '', loading: false, canWrite: true, onWrite: async () => ({ ok: true as const }), isPinned: () => null }
    const facets = [{ field: 'namespace' as const, values: [{ value: 'web', count: 2 }, { value: 'db', count: 1 }], more: 0 }]
    const tree = fakeRender(() => Facets({ facets, picks: [], onPick: () => undefined, onClear: () => undefined, pins }))
    const names = elementsOf(tree, (p) => p['data-testid'] === 'logs-pin-on').map((e) => e.props['aria-label'])
    expect(names).toEqual(['Pin for me: namespace', 'Pin for me: namespace=web', 'Pin for me: namespace=db'])
  })
})
