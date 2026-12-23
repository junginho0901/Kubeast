import { describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender } from '@/testing/fakeHooks'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: { value?: string }) => (o?.value ? `${key}|${o.value}` : key) }),
}))
vi.mock('../strings', () => ({}))

import DiffLegend from './DiffLegend'

const words = (tree: unknown, id: string) => JSON.stringify(elementsOf(tree, (p) => p['data-testid'] === id)[0]!.props.children)

describe('the words of a comparison legend', () => {
  it('say the second range for two ranges', () => {
    const tree = fakeRender(() => DiffLegend({ max: 0.1 }))
    expect(words(tree, 'profile-diff-legend-up')).toContain('dashboards.profiles.legendUp')
    expect(words(tree, 'profile-diff-legend-up')).not.toContain('|')
  })

  it('name the label and the value the second profile was read with for two values', () => {
    const tree = fakeRender(() => DiffLegend({ max: 0.1, compared: { by: 'pod', a: 'web-1', b: 'web-2' } }))
    expect(words(tree, 'profile-diff-legend-up')).toContain('dashboards.profiles.legendUpValue|pod=web-2')
    expect(words(tree, 'profile-diff-legend-down')).toContain('dashboards.profiles.legendDownValue|pod=web-2')
  })
})
