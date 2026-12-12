import { afterEach, describe, expect, it, vi } from 'vitest'
import { client } from './api/client'
import { configurationApi } from './api/configuration'
import { customResourcesApi } from './api/custom_resources'
import { networkApi } from './api/network'
import { securityApi } from './api/security'
import { storageApi } from './api/storage'
import { workloadsApi } from './api/workloads'
import { listNamespaceFromUrl, listSegmentFromUrl, listUrlOfWatchPath } from '@/utils/forbiddenResource'

// First rows send the event a read of their list sends under the address listUrlOfWatchPath gives for the page's watch
// path, and the list stores key that address by its segment and namespace (listSegmentFromUrl, listNamespaceFromUrl).
// Each list page that reads through rowsFirst is here with the paths it watches and the read it makes, both as its
// source writes them: the address of each watch path keys as the address its read GETs.

const pageSources = import.meta.glob(['../pages/**/*.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const api = { ...configurationApi, ...customResourcesApi, ...networkApi, ...securityApi, ...storageApi, ...workloadsApi }
type Api = typeof api

// all: the path of every namespace, each: the path of one as the page writes it, reads: the api functions the page calls
type Page = { page: string; all?: string; each: string; reads: (keyof Api)[]; read: (a: Api, ns: string) => Promise<unknown> }
const NS = '${selectedNamespace}'
const inNamespace = (each: string, ns: string) => each.replace(NS, ns)

const PAGES: Page[] = [
  { page: 'cluster/Leases.tsx', all: '/apis/coordination.k8s.io/v1/leases', each: `/apis/coordination.k8s.io/v1/namespaces/${NS}/leases`, reads: ['getAllLeases', 'getLeases'], read: (a, ns) => (ns === 'all' ? a.getAllLeases(false) : a.getLeases(ns, false)) },
  { page: 'cluster/LimitRanges.tsx', all: '/api/v1/limitranges', each: `/api/v1/namespaces/${NS}/limitranges`, reads: ['getAllLimitRanges', 'getLimitRanges'], read: (a, ns) => (ns === 'all' ? a.getAllLimitRanges() : a.getLimitRanges(ns)) },
  { page: 'cluster/MutatingWebhookConfigurations.tsx', each: '/apis/admissionregistration.k8s.io/v1/mutatingwebhookconfigurations', reads: ['getMutatingWebhookConfigurations'], read: (a) => a.getMutatingWebhookConfigurations(false) },
  { page: 'cluster/PriorityClasses.tsx', each: '/apis/scheduling.k8s.io/v1/priorityclasses', reads: ['getPriorityClasses'], read: (a) => a.getPriorityClasses(false) },
  { page: 'cluster/ResourceQuotas.tsx', all: '/api/v1/resourcequotas', each: `/api/v1/namespaces/${NS}/resourcequotas`, reads: ['getAllResourceQuotas', 'getResourceQuotas'], read: (a, ns) => (ns === 'all' ? a.getAllResourceQuotas(false) : a.getResourceQuotas(ns, false)) },
  { page: 'cluster/RuntimeClasses.tsx', each: '/apis/node.k8s.io/v1/runtimeclasses', reads: ['getRuntimeClasses'], read: (a) => a.getRuntimeClasses(false) },
  { page: 'cluster/ValidatingWebhookConfigurations.tsx', each: '/apis/admissionregistration.k8s.io/v1/validatingwebhookconfigurations', reads: ['getValidatingWebhookConfigurations'], read: (a) => a.getValidatingWebhookConfigurations(false) },
  { page: 'configuration/ConfigMaps.tsx', all: '/api/v1/configmaps', each: `/api/v1/namespaces/${NS}/configmaps`, reads: ['getAllConfigMaps', 'getConfigMaps'], read: (a, ns) => (ns === 'all' ? a.getAllConfigMaps(false) : a.getConfigMaps(ns, false)) },
  { page: 'custom-resources/CustomResourceDefinitions.tsx', each: '/apis/apiextensions.k8s.io/v1/customresourcedefinitions', reads: ['getCRDs'], read: (a) => a.getCRDs(false) },
  { page: 'network/EndpointSlices.tsx', all: '/api/v1/endpointslices', each: `/api/v1/namespaces/${NS}/endpointslices`, reads: ['getAllEndpointSlices', 'getEndpointSlices'], read: (a, ns) => (ns === 'all' ? a.getAllEndpointSlices(false) : a.getEndpointSlices(ns, false)) },
  { page: 'network/Endpoints.tsx', all: '/api/v1/endpoints', each: `/api/v1/namespaces/${NS}/endpoints`, reads: ['getAllEndpoints', 'getEndpoints'], read: (a, ns) => (ns === 'all' ? a.getAllEndpoints(false) : a.getEndpoints(ns, false)) },
  { page: 'network/IngressClasses.tsx', each: '/api/v1/ingressclasses', reads: ['getIngressClasses'], read: (a) => a.getIngressClasses(false) },
  { page: 'network/Ingresses.tsx', all: '/api/v1/ingresses', each: `/api/v1/namespaces/${NS}/ingresses`, reads: ['getAllIngresses', 'getIngresses'], read: (a, ns) => (ns === 'all' ? a.getAllIngresses(false) : a.getIngresses(ns, false)) },
  { page: 'network/NetworkPolicies.tsx', all: '/api/v1/networkpolicies', each: `/api/v1/namespaces/${NS}/networkpolicies`, reads: ['getAllNetworkPolicies', 'getNetworkPolicies'], read: (a, ns) => (ns === 'all' ? a.getAllNetworkPolicies(false) : a.getNetworkPolicies(ns, false)) },
  { page: 'network/Services.tsx', all: '/api/v1/services', each: `/api/v1/namespaces/${NS}/services`, reads: ['getAllServices', 'getServices'], read: (a, ns) => (ns === 'all' ? a.getAllServices(false) : a.getServices(ns, false)) },
  { page: 'security/ClusterRoleBindings.tsx', each: '/apis/rbac.authorization.k8s.io/v1/clusterrolebindings', reads: ['getClusterRoleBindings'], read: (a) => a.getClusterRoleBindings(false) },
  { page: 'security/ClusterRoles.tsx', each: '/apis/rbac.authorization.k8s.io/v1/clusterroles', reads: ['getClusterRoles'], read: (a) => a.getClusterRoles(false) },
  { page: 'security/RoleBindings.tsx', all: '/apis/rbac.authorization.k8s.io/v1/rolebindings', each: `/apis/rbac.authorization.k8s.io/v1/namespaces/${NS}/rolebindings`, reads: ['getAllRoleBindings', 'getRoleBindings'], read: (a, ns) => (ns === 'all' ? a.getAllRoleBindings(false) : a.getRoleBindings(ns, false)) },
  { page: 'security/Roles.tsx', all: '/api/v1/roles', each: `/api/v1/namespaces/${NS}/roles`, reads: ['getAllRoles', 'getRoles'], read: (a, ns) => (ns === 'all' ? a.getAllRoles(false) : a.getRoles(ns, false)) },
  { page: 'security/ServiceAccounts.tsx', all: '/api/v1/serviceaccounts', each: `/api/v1/namespaces/${NS}/serviceaccounts`, reads: ['getAllServiceAccounts', 'getServiceAccounts'], read: (a, ns) => (ns === 'all' ? a.getAllServiceAccounts(false) : a.getServiceAccounts(ns, false)) },
  { page: 'storage/PersistentVolumeClaims.tsx', all: '/api/v1/pvcs', each: `/api/v1/namespaces/${NS}/pvcs`, reads: ['getPVCs'], read: (a, ns) => a.getPVCs(ns === 'all' ? undefined : ns, false) },
  { page: 'storage/PersistentVolumes.tsx', each: '/api/v1/pvs', reads: ['getPVs'], read: (a) => a.getPVs() },
  { page: 'storage/StorageClasses.tsx', each: '/api/v1/storageclasses', reads: ['getStorageClasses'], read: (a) => a.getStorageClasses(false) },
  { page: 'storage/VolumeAttachments.tsx', each: '/api/v1/volumeattachments', reads: ['getVolumeAttachments'], read: (a) => a.getVolumeAttachments(false) },
  { page: 'workloads/CronJobs.tsx', all: '/apis/batch/v1/cronjobs', each: `/apis/batch/v1/namespaces/${NS}/cronjobs`, reads: ['getAllCronJobs', 'getCronJobs'], read: (a, ns) => (ns === 'all' ? a.getAllCronJobs(false) : a.getCronJobs(ns, false)) },
  { page: 'workloads/DaemonSets.tsx', all: '/apis/apps/v1/daemonsets', each: `/apis/apps/v1/namespaces/${NS}/daemonsets`, reads: ['getAllDaemonSets', 'getDaemonSets'], read: (a, ns) => (ns === 'all' ? a.getAllDaemonSets(false) : a.getDaemonSets(ns, false)) },
  { page: 'workloads/Deployments.tsx', all: '/apis/apps/v1/deployments', each: `/apis/apps/v1/namespaces/${NS}/deployments`, reads: ['getAllDeployments', 'getDeployments'], read: (a, ns) => (ns === 'all' ? a.getAllDeployments(false) : a.getDeployments(ns, false)) },
  { page: 'workloads/HPAs.tsx', all: '/apis/autoscaling/v2/horizontalpodautoscalers', each: `/apis/autoscaling/v2/namespaces/${NS}/horizontalpodautoscalers`, reads: ['getAllHPAs', 'getHPAs'], read: (a, ns) => (ns === 'all' ? a.getAllHPAs(false) : a.getHPAs(ns, false)) },
  { page: 'workloads/Jobs.tsx', all: '/apis/batch/v1/jobs', each: `/apis/batch/v1/namespaces/${NS}/jobs`, reads: ['getAllJobs', 'getJobs'], read: (a, ns) => (ns === 'all' ? a.getAllJobs(false) : a.getJobs(ns, false)) },
  { page: 'workloads/PDBs.tsx', all: '/apis/policy/v1/poddisruptionbudgets', each: `/apis/policy/v1/namespaces/${NS}/poddisruptionbudgets`, reads: ['getAllPDBs', 'getPDBs'], read: (a, ns) => (ns === 'all' ? a.getAllPDBs(false) : a.getPDBs(ns, false)) },
  { page: 'workloads/ReplicaSets.tsx', all: '/apis/apps/v1/replicasets', each: `/apis/apps/v1/namespaces/${NS}/replicasets`, reads: ['getAllReplicaSets', 'getReplicaSets'], read: (a, ns) => (ns === 'all' ? a.getAllReplicaSets(false) : a.getReplicaSets(ns, false)) },
  { page: 'workloads/StatefulSets.tsx', all: '/apis/apps/v1/statefulsets', each: `/apis/apps/v1/namespaces/${NS}/statefulsets`, reads: ['getAllStatefulSets', 'getStatefulSets'], read: (a, ns) => (ns === 'all' ? a.getAllStatefulSets(false) : a.getStatefulSets(ns, false)) },
]

const keyOf = (url: string) => ({ segment: listSegmentFromUrl(url), namespace: listNamespaceFromUrl(url) })

describe('the address first rows answer a list under', () => {
  afterEach(() => vi.restoreAllMocks())

  it('holds every list page that reads through rowsFirst', () => {
    const through = Object.entries(pageSources)
      .filter(([, src]) => src.includes('rowsFirst('))
      .map(([file]) => file.replace('../pages/', ''))
      .sort()
    expect(PAGES.map((p) => p.page).sort()).toEqual(through)
  })

  it.each(PAGES.map((p) => [p.page, p] as const))('%s: each path it watches keys as the read it makes', async (_page, p) => {
    const src = pageSources[`../pages/${p.page}`]
    for (const name of p.reads) expect(src).toContain(`api.${name}(`)
    expect(src).toContain(p.each)
    if (p.all) expect(src).toContain(`'${p.all}'`)
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: [] })
    const cases: [string, string][] = p.all ? [[p.all, 'all'], [inNamespace(p.each, 'web'), 'web']] : [[p.each, '']]
    for (const [watchPath, ns] of cases) {
      get.mockClear()
      await p.read(api, ns)
      expect(get).toHaveBeenCalledTimes(1)
      expect(keyOf(listUrlOfWatchPath(watchPath))).toEqual(keyOf(String(get.mock.calls[0][0])))
    }
  })

  it('draws the empty row of every such page under the segment its list is stored by, or a failed list is never told', () => {
    const rows = new Set(Object.values(pageSources).flatMap((src) => [...src.matchAll(/<TableEmptyRow[^>]*?resource="([^"]+)"/g)].map((m) => m[1])))
    const missing = PAGES.map((p) => listSegmentFromUrl(listUrlOfWatchPath(p.each))).filter((seg) => !rows.has(seg))
    expect(missing).toEqual([])
  })

  it('the CRD list reads its refusal first: a 403 shows the refusal row, only another failure the reason and a retry', () => {
    const s = pageSources['../pages/custom-resources/CustomResourceDefinitions.tsx']
    expect(s).toContain("const crdsRefused = useForbidden('crds')")
    expect(s).toContain('error={Array.isArray(crds) || crdsRefused ? undefined : crdsError}')
  })

  it('reads the namespace and the kind of a path, whatever its group and query', () => {
    expect(listUrlOfWatchPath('/apis/apps/v1/namespaces/web/deployments')).toBe('/cluster/namespaces/web/deployments')
    expect(listUrlOfWatchPath('/api/v1/namespaces/web/configmaps?watch=1')).toBe('/cluster/namespaces/web/configmaps')
    expect(listUrlOfWatchPath('/apis/apps/v1/deployments')).toBe('/cluster/deployments')
    expect(listUrlOfWatchPath('/apis/autoscaling/v2/namespaces/web/horizontalpodautoscalers')).toBe('/cluster/namespaces/web/hpas')
    expect(listUrlOfWatchPath('/api/v1/persistentvolumes')).toBe('/cluster/pvs')
    expect(listUrlOfWatchPath('/api/v1/namespaces')).toBe('/cluster/namespaces')
    // a namespace named as the path's own word
    expect(listUrlOfWatchPath('/api/v1/namespaces/namespaces/services')).toBe('/cluster/namespaces/namespaces/services')
  })
})
