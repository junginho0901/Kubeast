import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import { WorkloadActionBody } from './WorkloadActionBody'
import { WorkloadActionDialog } from './WorkloadActionDialog'

// The Scale window hands an unread HPA list to its body and tells the floating chat.

const ui = vi.hoisted(() => ({ hpas: undefined as unknown, error: null as unknown, told: [] as { data: Record<string, unknown> }[] }))
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (o: { queryKey: unknown[] }) => (o.queryKey[0] === 'workload-action-hpas' ? { data: ui.hpas, error: ui.error } : { data: { spec: { replicas: 2 } }, error: null }),
  useMutation: () => ({ mutate: () => {}, reset: () => {}, isPending: false, error: null }),
  useQueryClient: () => ({}),
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: never) => { ui.told.push(input) } }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }) }))
vi.mock('../useWindowWrite', () => ({ useWindowWrite: () => () => {} }))

afterEach(() => { fakeUnmount(); ui.told = [] })

const draw = () => {
  const tree = fakeRender(() => WorkloadActionDialog({ action: 'scale', kind: 'Deployment', namespace: 'shop', name: 'web', onClose: () => {}, onDone: () => {} }))
  return { body: elementsOf(tree, (_, type) => type === WorkloadActionBody)[0].props, told: ui.told.at(-1)!.data }
}

describe('the Scale window and an HPA list it could not read', () => {
  it('tells its body and the floating chat', () => {
    ui.hpas = undefined
    ui.error = new Error('500')
    const { body, told } = draw()
    expect(body.hpaUnread).toBe(true)
    expect(told.hpa_unread).toBe(true)
  })
  it('tells neither when the list was read', () => {
    ui.hpas = []
    ui.error = null
    const { body, told } = draw()
    expect(body.hpaUnread).toBe(false)
    expect(told.hpa_unread).toBeUndefined()
  })
})
