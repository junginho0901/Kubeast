import { describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender } from '@/testing/fakeHooks'
import NodeActions from './NodeActions'
import { ActionButton } from '@/components/ui/ActionButton'
import NodeShellSection from '@/pages/account/NodeShellSection'

// Chart nodeShell.enabled=false: the server refuses every node shell, so neither the node's Debug button nor the
// Account page's Node Shell card is drawn. A server that does not say, or an answer not in yet, draws them.

const server = vi.hoisted(() => ({ features: undefined as unknown }))

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: server.features }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, permissions: { '*': ['*'] } }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/components/dock/DockContext', () => ({ useDock: () => ({ openTerminal: () => true }) }))
vi.mock('../useDetailLabel', () => ({ useDetailLabel: () => (s: string) => s }))

const data = {
  nodeDescribe: {}, cordonMut: {}, uncordonMut: {}, drainMut: {}, drainStatus: 'idle', drainPods: [],
  nodeShellSettings: { isEnabled: true }, isLinuxNode: true,
} as never

const debugButtons = () => {
  const tree = fakeRender(() => NodeActions({ name: 'node-1', tr: (key: string) => key, data }))
  return elementsOf(tree, (_, type) => type === ActionButton).filter((el) => el.props.children === 'nodes.actions.debug').length
}
const card = () => fakeRender(() => NodeShellSection({ ready: true }))

describe.each([
  ['off', { nodeShell: { enabled: false } }, false],
  ['on', { nodeShell: { enabled: true } }, true],
  ['not said by the server', { prometheus: { enabled: true } }, true],
  ['not read yet', undefined, true],
])('node shell %s', (_, features, shown) => {
  it('shows the Debug button and the Account card accordingly', () => {
    server.features = features
    expect(debugButtons()).toBe(shown ? 1 : 0)
    expect(card() !== null).toBe(shown)
  })
})
