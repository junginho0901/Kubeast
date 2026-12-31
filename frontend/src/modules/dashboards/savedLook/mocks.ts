// What the saved looks are drawn without: the reads of a cluster and the server. Imported before anything that draws.
import { vi } from 'vitest'

await vi.hoisted(async () => (await import('./env')).installLookDom())
vi.mock('uplot', async (original) => {
  const { plots } = await import('./plots')
  const Real = (await original<{ default: new (...args: unknown[]) => object }>()).default
  class Seen extends Real {
    constructor(...args: unknown[]) {
      super(...args)
      plots.push(this as never)
    }
  }
  return { default: Seen }
})
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('../api', async () => {
  const { LIST_ANSWERS } = await import('./data')
  return { queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: { list: async () => ({ items: LIST_ANSWERS.dashboards }) } }
})
vi.mock('../panels/consoleReads', async () => {
  const { LIST_ANSWERS } = await import('./data')
  return { readTimeline: async () => LIST_ANSWERS.timeline, readIssues: async () => LIST_ANSWERS.issues, readCalls: async () => LIST_ANSWERS.calls }
})
vi.mock('@/services/api', async (original) => {
  const { LIST_ANSWERS } = await import('./data')
  const real = await original<typeof import('@/services/api')>()
  return { ...real, api: { ...real.api, getClusterFeatures: async () => ({ ai: { enabled: true }, alertInvestigation: { enabled: true } }), listAlertInbox: async () => LIST_ANSWERS.alerts } }
})
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1', clusters: [] }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterSettled: () => true, useClusterList: () => ({ data: [], isError: false, failureCount: 0 }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null, permissions: [] }) }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['dashboards'], known: true }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))

