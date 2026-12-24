import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => { const w = ((globalThis as any).window ??= new EventTarget()); (w as any).location ??= { search: '', pathname: '/' } })
const s = vi.hoisted(() => ({ answer: (_: number): any => ({}) }))
vi.mock('react', async (o) => { const { fakeHooks } = await import('@/testing/fakeHooks'); return { ...(await o() as any), ...fakeHooks } })
vi.mock('@tanstack/react-query', async (o) => ({ ...(await o() as any), useQueryClient: () => ({}), useQuery: (q: any) => s.answer(q.queryKey[2]) }))
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import { useServerPods } from '@/components/resource-detail/useServerPods'
import { ActionButton } from '@/components/ui/ActionButton'

// A window that reads the server's pages (PriorityClass, RuntimeClass, ClusterRoleBinding): a page that failed still has the pager,
// so the pages that did answer can be asked again; the count and the rows are not drawn for it.
const status = (n: number) => Object.assign(new Error(`HTTP ${n}`), { response: { status: n } })
const buttons = (n: unknown) => elementsOf(n, (_p, t) => t === ActionButton)

describe('the pager of a window whose second page failed', () => {
  afterEach(() => fakeUnmount())
  const run = () => fakeRender(() => useServerPods({ priority_class: 'high' } as any, 10))
  const pageOneAnswered = () => ({ data: { items: [{ name: 'a' }], total: 25 }, error: null, isLoading: false })

  it('keeps Prev and Next after a 502, and shows no rows or count', () => {
    s.answer = (p) => (p === 1 ? pageOneAnswered() : { data: undefined, error: status(502), isLoading: false })
    let r = run()
    expect(buttons(r.nav)).toHaveLength(2)
    ;(buttons(r.nav)[1].props.onClick as () => void)()
    r = run()
    expect(r.unread).toBe(true)
    expect(r.items).toEqual([])
    expect(buttons(r.nav)).toHaveLength(2)
  })

  it('a refusal draws no pager: its rows are not on screen', () => {
    s.answer = (p) => (p === 1 ? pageOneAnswered() : { data: undefined, error: status(403), isLoading: false })
    let r = run()
    ;(buttons(r.nav)[1].props.onClick as () => void)()
    r = run()
    expect(r.nav).toBeNull()
  })
})
