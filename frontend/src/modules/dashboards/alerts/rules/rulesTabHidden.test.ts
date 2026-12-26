import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const answer = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))

// the tab asks the features which screen it is: here the store's (mode a)
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }) }))
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('react-router-dom', () => ({ Link: 'Link', useNavigate: () => vi.fn() }))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: answer.value }) }))
vi.mock('@/services/api/client', () => ({ client: {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({}) }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({}) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: vi.fn() }))
vi.mock('../../strings', () => ({}))

import AlertRulesTab from './AlertRulesTab'

const shown = (id: string) => elementsOf(fakeRender(() => AlertRulesTab()), (p) => (p as Record<string, unknown>)['data-testid'] === id).length

describe('the Rules tab of a shared store with rules it does not show', () => {
  beforeEach(() => fakeUnmount())

  it('says how many and does not say the store holds no rule', () => {
    answer.value = { shared: true, unlabelled: 2, rules: [] }
    expect([shown('alert-rules-unlabelled'), shown('alert-rules-empty')]).toEqual([1, 0])
    fakeUnmount()
    answer.value = { shared: true, rules: [] }
    expect([shown('alert-rules-unlabelled'), shown('alert-rules-empty')]).toEqual([0, 1])
  })
})
