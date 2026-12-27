import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

// The Cluster View Logs tab holds the container picker and the log source; the log itself (follow or once, the caps'
// events, pause, filters) is the shared log view, whose streams components/logs/useLogView.test.ts holds. A followed log
// refused at the account's cap says so there, in place of "No logs" or a stream error.

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@/hooks/useLogFilesAvailable', () => ({ useLogFilesAvailable: () => false }))
vi.mock('@/hooks/useLogSearchAvailable', () => ({ useLogSearchAvailable: () => false }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
const dock = vi.hoisted(() => ({ openLogs: vi.fn(() => true) }))
vi.mock('@/components/dock/DockContext', () => ({ useDock: () => dock }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))

import PodLogView from '@/components/logs/PodLogView'
import { PodLogsTab } from './PodLogsTab'

afterEach(() => fakeUnmount())

const tr = (_key: string, fallback: string) => fallback
const pod = { name: 'web-0', namespace: 'shop', containers: [{ name: 'app' }] }

describe('the Logs tab', () => {
  it('shows one shared log view of the picked container of that pod, followed as soon as it is shown', () => {
    const props = { pod, selectedContainer: 'app', onSelectContainer: () => {}, containerSearchQuery: '', onContainerSearchChange: () => {}, tr }
    const views = elementsOf(fakeRender(() => PodLogsTab(props)), (_, type) => type === PodLogView)
    expect(views).toHaveLength(1)
    expect(views[0].props).toMatchObject({ namespace: 'shop', pod: 'web-0', container: 'app', defaultMode: 'follow' })
    expect(views[0].props.manual).toBeUndefined()
  })

  it('pins the log to the Dock and then closes the Pod window, which would lie over it', () => {
    const onPinned = vi.fn()
    const props = { pod, selectedContainer: 'app', onSelectContainer: () => {}, containerSearchQuery: '', onContainerSearchChange: () => {}, tr, onPinned }
    const onPin = () => elementsOf(fakeRender(() => PodLogsTab(props)), (_, type) => type === PodLogView)[0].props.onPin as (s: unknown) => void
    dock.openLogs.mockReturnValueOnce(false)
    onPin()({})
    expect(onPinned, 'a refused pin keeps the window').not.toHaveBeenCalled()
    onPin()({})
    expect(dock.openLogs).toHaveBeenLastCalledWith('c1', { namespace: 'shop', pod: 'web-0', container: 'app' }, {})
    expect(onPinned).toHaveBeenCalledTimes(1)
  })

  it('shows the view of another container when another is picked', () => {
    const props = { pod: { ...pod, containers: [{ name: 'app' }, { name: 'sidecar' }] }, selectedContainer: 'sidecar', onSelectContainer: () => {}, containerSearchQuery: '', onContainerSearchChange: () => {}, tr }
    const views = elementsOf(fakeRender(() => PodLogsTab(props)), (_, type) => type === PodLogView)
    expect(views[0].props.container).toBe('sidecar')
  })

  it('offers the init containers in the picker, marked', () => {
    const props = { pod: { ...pod, init_containers: [{ name: 'migrate' }] }, selectedContainer: 'app', onSelectContainer: () => {}, containerSearchQuery: '', onContainerSearchChange: () => {}, tr }
    const picker = () => elementsOf(fakeRender(() => PodLogsTab(props)), (_, type) => type === PodLogView)[0].props.leading
    const open = elementsOf(picker(), (p) => typeof p.onClick === 'function' && 'open' in p)[0].props.onClick as () => void
    open()
    const items = elementsOf(picker(), (p) => typeof p.onPress === 'function')
    expect(items.map((i) => elementsOf(i, (p) => typeof p.children === 'string').map((e) => e.props.children).join(' '))).toEqual(['migrate Init container', 'app'])
  })
})
