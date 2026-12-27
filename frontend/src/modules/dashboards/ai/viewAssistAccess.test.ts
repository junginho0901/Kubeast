import { expect, it, vi } from 'vitest'

const asked = vi.hoisted(() => ({ keys: [] as unknown[] }))
vi.mock('@tanstack/react-query', () => ({ useQuery: (o: { queryKey: unknown[] }) => { asked.keys.push(o.queryKey[0]); return { data: { permissions_matrix: { '*': ['*'] } } } } }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => 'on' }))

import { useViewAssistAccess } from './useViewAssist'

// Every dashboard view and every "Explain" button asks this of the person's grants.
it('reads who the person is and nothing else', () => {
  expect(useViewAssistAccess('c1', 'c1').explain).toBe(true)
  expect(asked.keys).toEqual(['me'])
})
