import { describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender } from '@/testing/fakeHooks'
import { setCurrentClusterRef } from '@/services/clusterRef'

// A span's link asks first and goes after: the drawer and the screens it opens read the cluster selected then.

const answer = vi.hoisted(() => ({ run: () => {}, opened: vi.fn(), went: vi.fn(), result: {} as Record<string, unknown> }))

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('react-router-dom', () => ({ useNavigate: () => answer.went, Link: () => null }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: answer.opened }) }))
vi.mock('./spanLinkResult', async (original) => ({
  ...(await original<typeof import('./spanLinkResult')>()),
  spanLinkResult: async () => {
    answer.run()
    return { kind: 'spanToLogs', ...answer.result }
  },
}))

import SpanLinks from './SpanLinks'

const click = async (meanwhile: () => void, result: Record<string, unknown> = { state: 'pod', namespace: 'apps', pod: 'shop-1' }) => {
  answer.result = result
  answer.went.mockClear()
  setCurrentClusterRef('a')
  answer.run = meanwhile
  answer.opened.mockClear()
  const span = { spanId: '1', name: 'GET /', service: 'shop', namespace: 'apps' }
  const tree = fakeRender(() => SpanLinks({ span, traceId: 't', cluster: 'a' } as never))
  const button = elementsOf(tree, (p) => String(p['data-testid']).startsWith('span-link-'))[0]
  await (button.props.onClick as () => Promise<void>)()
}

describe('a span\'s Pod button', () => {
  it('opens the pod on the cluster it was pressed on, and nothing once another one is selected', async () => {
    await click(() => {})
    expect(answer.opened).toHaveBeenCalledOnce()
    await click(() => setCurrentClusterRef('b'))
    expect(answer.opened).not.toHaveBeenCalled()
  })

  it('goes to a link\'s screen on the cluster it was pressed on, and nowhere once another one is selected', async () => {
    const go = { state: 'go', href: '/explore?cluster=a' }
    await click(() => {}, go)
    expect(answer.went).toHaveBeenCalledWith('/explore?cluster=a')
    await click(() => setCurrentClusterRef('b'), go)
    expect(answer.went).not.toHaveBeenCalled()
  })
})
