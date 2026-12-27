import { mount, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({ types: [] as string[], onRange: undefined as ((r: { from: string; to: string }) => void) | undefined }))

vi.mock('react-i18next', () => ({ Trans: () => null, useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => ({ profiles: { choices: [{ name: 'a', default: true }] } }) }))
vi.mock('../TimeRangePicker', () => ({ default: (p: { onRange: typeof seen.onRange }) => { seen.onRange = p.onRange; return null } }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (o: { queryKey: unknown[] }) => {
    // the range the type list would be read over, as the query key names it
    if (o.queryKey[2] === 'types') seen.types.push(`${o.queryKey[5]} ${o.queryKey[6]}`)
    return { data: undefined, error: null, isError: false, isFetching: false, isLoading: false, isPending: false, refetch: () => undefined }
  },
}))

import ProfilesView from './ProfilesView'

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null; vi.useRealTimers() })

describe('choosing a range on the Profiles screen', () => {
  it('reads the type list of the chosen range alone, not the old range at the new moment too', async () => {
    mounted = await mount(createElement(MemoryRouter, { initialEntries: ['/profiles'] }, createElement(ProfilesView)))
    await mounted.settle()
    const before = new Set(seen.types)
    // a moment later, as a person's press is
    await new Promise((r) => setTimeout(r, 20))
    await act(async () => { seen.onRange!({ from: 'now-5m', to: 'now' }) })
    await mounted.settle()
    expect([...new Set(seen.types)].filter((k) => !before.has(k))).toHaveLength(1)
  })
})
