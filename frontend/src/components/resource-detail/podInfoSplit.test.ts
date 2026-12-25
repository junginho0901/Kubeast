import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, a?: { defaultValue?: string }) => a?.defaultValue ?? key }) }))
vi.mock('@/hooks/useLogFilesAvailable', () => ({ useLogFilesAvailable: () => false }))
vi.mock('@/hooks/useLogSearchAvailable', () => ({ useLogSearchAvailable: () => false }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
const dock = vi.hoisted(() => ({ openLogs: vi.fn(() => true) }))
vi.mock('@/components/dock/DockContext', () => ({ useDock: () => dock }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))

import PodLogView from '@/components/logs/PodLogView'
import PodLogsSection from './PodLogsSection'
import WorkloadLogsSection from './WorkloadLogsSection'
import { podLogTail } from './podLogTail'

afterEach(() => fakeUnmount())

const logViews = (tree: unknown) => elementsOf(tree, (_p, type) => type === PodLogView)

describe('the Pod drawer split into its logs and terminal parts', () => {
  it('tells the floating chat the log tail only once the logs are shown and read', () => {
    expect(podLogTail({ shown: false, data: 'line' })).toEqual({})
    expect(podLogTail({ shown: true, data: undefined })).toEqual({})
    expect(podLogTail({ shown: true, data: '' })).toEqual({})
    expect(podLogTail({ shown: true, data: 'a\nb' })).toEqual({ log_tail: 'a\nb' })
  })

  it('keeps the last 1500 characters of a longer log', () => {
    const data = 'x'.repeat(100) + 'y'.repeat(1500)
    expect(podLogTail({ shown: true, data })).toEqual({ log_tail: 'y'.repeat(1500) })
    expect(podLogTail({ shown: true, data: 'z'.repeat(1500) }).log_tail).toHaveLength(1500)
  })

  it('draws the Pod drawer logs as one log view of the pod, read when asked, on the first container, and as a place the diagnosis can point to', () => {
    const onRead = vi.fn()
    const tree = fakeRender(() => PodLogsSection({ name: 'web-0', namespace: 'shop', containerNames: ['app', 'side'], onRead }))
    const views = logViews(tree)
    expect(views).toHaveLength(1)
    expect(views[0].props).toMatchObject({ namespace: 'shop', pod: 'web-0', container: 'app', manual: true, defaultMode: 'once', onRead })
    expect(elementsOf(tree, (p) => p['data-diagnosis-target'] === 'logs')).toHaveLength(1)
  })

  it('pins the log to a Dock window of the cluster on screen', () => {
    const settings = { mode: 'once' }
    const pin = (tree: unknown) => (logViews(tree)[0].props.onPin as (s: unknown) => void)(settings)
    pin(fakeRender(() => PodLogsSection({ name: 'web-0', namespace: 'shop', containerNames: ['app'] })))
    expect(dock.openLogs).toHaveBeenLastCalledWith('c1', { namespace: 'shop', pod: 'web-0', container: 'app' }, settings)
    fakeUnmount()
    pin(fakeRender(() => WorkloadLogsSection({ kind: 'Deployment', namespace: 'shop', name: 'web', containerNames: ['app'] })))
    expect(dock.openLogs).toHaveBeenLastCalledWith('c1', { namespace: 'shop', workload: { kind: 'Deployment', name: 'web' }, container: 'app' }, settings)
  })

  it('draws a workload drawer logs as one log view of the workload\'s pods that follows, and nothing for a kind that has no logs of its own', () => {
    const tree = fakeRender(() => WorkloadLogsSection({ kind: 'Deployment', namespace: 'shop', name: 'web', containerNames: ['app'] }))
    const views = logViews(tree)
    expect(views).toHaveLength(1)
    expect(views[0].props).toMatchObject({ namespace: 'shop', workload: { kind: 'Deployment', name: 'web' }, container: 'app', manual: true, defaultMode: 'follow' })
    expect(elementsOf(tree, (p) => p['data-diagnosis-target'] === 'logs')).toHaveLength(1)
    fakeUnmount()
    expect(fakeRender(() => WorkloadLogsSection({ kind: 'Service', namespace: 'shop', name: 's' }))).toBeNull()
  })
})
