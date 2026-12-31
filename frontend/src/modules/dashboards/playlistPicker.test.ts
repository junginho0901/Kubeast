import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// the keys the picker's read was asked for, one per distinct search text it would send
const asked = vi.hoisted(() => ({ keys: new Set<string>() }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (o: { queryKey: unknown[] }) => {
    asked.keys.add(JSON.stringify(o.queryKey))
    return { data: undefined, isLoading: false, isError: false, error: null }
  },
}))

import PlaylistEditor from './PlaylistEditor'

// Searching for a dashboard to add reads the list once the text has stayed the same for a moment, not on each key.

const draw = () => fakeRender(() => PlaylistEditor({ playlist: null, cluster: 'c1', ownerOnlyLocked: false, maySetAccess: false, onSave: vi.fn(), onClose: vi.fn() }))
const search = () => (elementsOf(draw(), () => true) as Array<{ props: Record<string, unknown> }>).find((e) => e.props['data-testid'] === 'playlist-search')!
const type = (text: string) => (search().props.onChange as (e: unknown) => void)({ target: { value: text } })

beforeEach(() => { vi.useFakeTimers(); asked.keys.clear() })
afterEach(() => { fakeUnmount(); vi.useRealTimers() })

describe('the playlist picker search', () => {
  it('asks once for a run of keys, after it stops', async () => {
    draw()
    const typed = 'checkout-service-prod'
    for (let n = 1; n <= typed.length; n++) {
      type(typed.slice(0, n))
      draw()
      await vi.advanceTimersByTimeAsync(20)
    }
    expect(asked.keys.size).toBeLessThanOrEqual(1)
    await vi.advanceTimersByTimeAsync(300)
    draw()
    expect(asked.keys.size).toBe(2)
    expect([...asked.keys].some((k) => k.includes(typed))).toBe(true)
  })
})
