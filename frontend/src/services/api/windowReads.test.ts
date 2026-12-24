import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A drawer's own read of what hangs on its object is the drawer's to say: a Node window's read of the pods on the node
// that is refused (403) or fails (5xx) must not become the Nodes list's refusal or failure (the banner, an empty table's
// "no permission" or "server error"), as a window of a workload's pods does not (api/pods.ts `ofWindow`).

type Modules = {
  store: typeof import('../listStatusStore')
  forbidden: typeof import('../forbiddenStore')
  client: typeof import('./client')['client']
  clusterApi: typeof import('./cluster')['clusterApi']
  networkApi: typeof import('./network')['networkApi']
  configurationApi: typeof import('./configuration')['configurationApi']
}

let m: Modules
const answering = (status: number, detail: string) => {
  m.client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    throw new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, null, { status, statusText: '', data: { detail }, headers: {}, config })
  }
}
const settled = (p: Promise<unknown>) => p.then(() => undefined, () => undefined)

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '' } }))
  m = {
    store: await import('../listStatusStore'),
    forbidden: await import('../forbiddenStore'),
    client: (await import('./client')).client,
    clusterApi: (await import('./cluster')).clusterApi,
    networkApi: (await import('./network')).networkApi,
    configurationApi: (await import('./configuration')).configurationApi,
  }
})
afterEach(() => vi.unstubAllGlobals())

describe("the Node window's read of its pods", () => {
  it('refused: the Nodes list is not refused, and the banner is not told', async () => {
    answering(403, 'pods is forbidden: User "u" cannot list resource "pods"')
    await settled(m.clusterApi.getNodePods('n1'))
    expect(m.forbidden.isListForbidden('nodes')).toBe(false)
    expect(m.forbidden.forbiddenLabels()).toEqual([])
  })

  it('failed with 502: the Nodes list does not say "server error"', async () => {
    answering(502, 'the pod index did not answer')
    await settled(m.clusterApi.getNodePods('n1'))
    expect(m.store.getListStatus('nodes')).toBeUndefined()
  })
})

describe("a window's read of one object", () => {
  const reads: [string, () => Promise<unknown>][] = [
    ['a namespace describe', () => m.clusterApi.describeNamespace('shop')],
    ['a namespace YAML', () => m.clusterApi.getNamespaceYaml('shop')],
    ['a namespace quotas', () => m.clusterApi.getNamespaceResourceQuotas('shop')],
    ['a node describe', () => m.clusterApi.describeNode('n1')],
    ['a node events', () => m.clusterApi.getNodeEvents('n1')],
    ['a generic resource YAML', () => m.clusterApi.getResourceYaml('widgets', 'w', 'shop')],
    ['a service describe', () => m.networkApi.describeService('shop', 'web')],
    ['an ingress class read of its ingresses', () => m.networkApi.listIngressesByClass('nginx')],
    ['the effective network policies of a pod', () => m.networkApi.getEffectiveNetworkPolicies('shop', 'Pod', 'web-0')],
    ['a config map describe', () => m.configurationApi.describeConfigMap('shop', 'cfg')],
    ['a secret YAML', () => m.configurationApi.getSecretYaml('shop', 'sec')],
    ['a limit range violations', () => m.configurationApi.listPodsViolatingLimitRange('shop', 'lr')],
  ]

  it.each(reads)('%s: a refusal does not reach the banner or the list of its kind', async (_name, read) => {
    answering(403, 'forbidden: User "u" cannot get this')
    await settled(read())
    expect(m.forbidden.forbiddenLabels()).toEqual([])
  })

  it.each(reads)('%s: a failure does not become the list of its kind saying server error', async (_name, read) => {
    answering(502, 'the read did not answer')
    await settled(read())
    for (const segment of ['namespaces', 'nodes', 'services', 'ingressclasses', 'networkpolicies', 'configmaps', 'secrets', 'limitranges', 'resources']) {
      expect(m.store.getListStatus(segment), segment).toBeUndefined()
    }
  })

  it('a list read of the same kind is still refused to the banner', async () => {
    answering(403, 'forbidden: User "u" cannot list namespaces')
    await settled(m.clusterApi.getNamespaces())
    expect(m.forbidden.forbiddenLabels().length).toBeGreaterThan(0)
  })
})

describe("what hangs on a pod, a workload or a node in its window is that window's read", () => {
  const reads: [string, string, () => Promise<unknown>][] = []
  beforeEach(async () => {
    const [pods, workloads, policy] = await Promise.all([import('./pods'), import('./workloads'), import('./policyreports')])
    reads.length = 0
    reads.push(
      ['pod logs', 'pods', () => pods.podsApi.getPodLogs('shop', 'web-0', 'app')],
      ['log files', 'pods', () => pods.podsApi.listLogFiles('shop', 'web-0', 'app')],
      ['a log file', 'pods', () => pods.podsApi.getLogFileContent('shop', 'web-0', 'app', '/var/log/a', 10)],
      ['pod RBAC', 'pods', () => pods.podsApi.getPodRbac('shop', 'web-0')],
      ['a CronJob\'s Jobs', 'cronjobs', () => workloads.workloadsApi.getCronJobOwnedJobs('shop', 'nightly')],
      ['revisions', 'deployments', () => workloads.workloadsApi.getWorkloadRevisions('shop', 'web', 'Deployment')],
      ['policy reports of an object', 'policyreports', () => policy.policyReportsApi.getResourcePolicyReports('shop', 'Pod', 'web-0')],
      ['policy reports of a cluster object', 'policyreports', () => policy.policyReportsApi.getClusterResourcePolicyReports('Node', 'n1')],
      ['a drain status', 'nodes', () => m.clusterApi.getNodeDrainStatus('n1', 'd1')],
    )
  })

  it('refused: the list of its kind is not refused and the banner is not told', async () => {
    answering(403, 'forbidden: User "u" cannot get this')
    for (const [, segment, read] of reads) {
      await settled(read())
      expect(m.forbidden.isListForbidden(segment), segment).toBe(false)
    }
    expect(m.forbidden.forbiddenLabels()).toEqual([])
  })

  it('failed with 502: the list of its kind does not say server error', async () => {
    answering(502, 'the read did not answer')
    for (const [, segment, read] of reads) {
      await settled(read())
      expect(m.store.getListStatus(segment), segment).toBeUndefined()
    }
  })
})

describe("a describe of any kind is its window's read, whichever api file makes it", () => {
  const describes: [string, string, () => Promise<unknown>][] = []
  beforeEach(async () => {
    const [workloads, pods, storage, security, gateway, gpu, custom] = await Promise.all([
      import('./workloads'), import('./pods'), import('./storage'), import('./security'), import('./gateway'), import('./gpu'), import('./custom_resources'),
    ])
    describes.length = 0
    describes.push(
      ['a deployment describe', 'deployments', () => workloads.workloadsApi.describeDeployment('shop', 'web')],
      ['a stateful set describe', 'statefulsets', () => workloads.workloadsApi.describeStatefulSet('shop', 'db')],
      ['a pod describe', 'pods', () => pods.podsApi.describePod('shop', 'web-0')],
      ['a PVC describe', 'pvcs', () => storage.storageApi.describePVC('shop', 'data')],
      ['a role describe', 'roles', () => security.securityApi.describeRole('shop', 'r')],
      ['a gateway describe', 'gateways', () => gateway.gatewayApi.describeGateway('shop', 'gw')],
      ['a device class describe', 'deviceclasses', () => gpu.gpuApi.describeDeviceClass('dc')],
      ['a CRD describe', 'crds', () => custom.customResourcesApi.describeCRD('widgets.example.com')],
    )
  })

  it('refused: the list of its kind is not refused and the banner is not told', async () => {
    answering(403, 'forbidden: User "u" cannot get this')
    for (const [, segment, read] of describes) {
      await settled(read())
      expect(m.forbidden.isListForbidden(segment), segment).toBe(false)
    }
    expect(m.forbidden.forbiddenLabels()).toEqual([])
  })

  it('failed with 502: the list of its kind does not say server error', async () => {
    answering(502, 'the read did not answer')
    for (const [, segment, read] of describes) {
      await settled(read())
      expect(m.store.getListStatus(segment), segment).toBeUndefined()
    }
  })
})
