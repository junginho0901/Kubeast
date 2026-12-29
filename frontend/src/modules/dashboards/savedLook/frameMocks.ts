// What the frame is drawn without: its body, the read and what a browser would tell about the screen.
import { vi } from 'vitest'

await vi.hoisted(async () => (await import('./env')).installLookDom())
vi.mock('../screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('../WhyEmpty', () => ({ default: () => null }))
vi.mock('../usePanelResult', () => ({
  usePanelResult: () => ({ result: { frames: [{ refId: 'A', name: 'pod-a', labels: {}, times: [1, 2], values: [1, 2] }], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }),
}))
vi.mock('../useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('../useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('../exemplars', async (original) => ({ ...(await original<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('../panels/bodies', () => ({ PANEL_BODIES: new Proxy({}, { get: () => () => null }) }))
