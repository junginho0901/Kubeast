import { mount, type Mounted, type FakeNode } from '@/testing/renderTest'

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createElement, type ReactElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import Leases from '@/pages/cluster/Leases'
import LimitRanges from '@/pages/cluster/LimitRanges'
import MutatingAdmissionPolicies from '@/pages/cluster/MutatingAdmissionPolicies'
import MutatingWebhookConfigurations from '@/pages/cluster/MutatingWebhookConfigurations'
import PriorityClasses from '@/pages/cluster/PriorityClasses'
import ResourceQuotas from '@/pages/cluster/ResourceQuotas'
import RuntimeClasses from '@/pages/cluster/RuntimeClasses'
import ValidatingAdmissionPolicies from '@/pages/cluster/ValidatingAdmissionPolicies'
import ValidatingWebhookConfigurations from '@/pages/cluster/ValidatingWebhookConfigurations'
import ConfigMaps from '@/pages/configuration/ConfigMaps'
import Secrets from '@/pages/configuration/Secrets'
import CustomResourceDefinitions from '@/pages/custom-resources/CustomResourceDefinitions'
import BackendTLSPolicies from '@/pages/gateway/BackendTLSPolicies'
import GatewayClasses from '@/pages/gateway/GatewayClasses'
import Gateways from '@/pages/gateway/Gateways'
import GRPCRoutes from '@/pages/gateway/GRPCRoutes'
import HTTPRoutes from '@/pages/gateway/HTTPRoutes'
import ReferenceGrants from '@/pages/gateway/ReferenceGrants'
import ResourceClaims from '@/pages/gpu/ResourceClaims'
import ResourceClaimTemplates from '@/pages/gpu/ResourceClaimTemplates'
import EndpointSlices from '@/pages/network/EndpointSlices'
import Endpoints from '@/pages/network/Endpoints'
import IngressClasses from '@/pages/network/IngressClasses'
import Ingresses from '@/pages/network/Ingresses'
import NetworkPolicies from '@/pages/network/NetworkPolicies'
import Services from '@/pages/network/Services'
import ClusterRoleBindings from '@/pages/security/ClusterRoleBindings'
import ClusterRoles from '@/pages/security/ClusterRoles'
import RoleBindings from '@/pages/security/RoleBindings'
import Roles from '@/pages/security/Roles'
import ServiceAccounts from '@/pages/security/ServiceAccounts'
import PersistentVolumeClaims from '@/pages/storage/PersistentVolumeClaims'
import PersistentVolumes from '@/pages/storage/PersistentVolumes'
import StorageClasses from '@/pages/storage/StorageClasses'

const state = vi.hoisted(() => ({
  members: undefined as unknown,
  asked: [] as string[],
  rows: [] as Array<Record<string, unknown>>,
  ai: null as { source?: string; data: { filters: { app?: string; app_name?: string }; application_not_read?: number; applications_read_failed?: true } } | null,
  // the status the lists' reads fail with, 0 for none
  refused: 0,
}))
vi.mock('@/services/api', async (original) => {
  const real = await original<typeof import('@/services/api')>()
  const own: Record<string, unknown> = {
    getAppMembers: async (params: { resource: string }) => {
      state.asked.push(params.resource)
      if (state.members instanceof Error) throw state.members
      return state.members
    },
    getNamespaces: async () => [],
  }
  const list = /^get(All)?(Services|Endpoints|EndpointSlices|Ingresses|NetworkPolicies|IngressClasses|Gateways|HTTPRoutes|GRPCRoutes|ReferenceGrants|GatewayClasses|BackendTLSPolicies|PVCs|PVs|StorageClasses|ConfigMaps|Secrets|ServiceAccounts|Roles|RoleBindings|ClusterRoles|ClusterRoleBindings|ResourceClaims|ResourceClaimTemplates|ResourceQuotas|LimitRanges|Leases|PriorityClasses|RuntimeClasses|MutatingWebhookConfigurations|ValidatingWebhookConfigurations|ValidatingAdmissionPolicies|MutatingAdmissionPolicies|CRDs)$/
  // a namespace is a string; a cluster's list takes none, or only force
  const rowsOf = async (ns?: unknown) => {
    if (state.refused) throw Object.assign(new Error('failed'), { response: { status: state.refused, data: { detail: 'no' } } })
    return state.rows.filter((r) => typeof ns !== 'string' || r.namespace === ns)
  }
  return { ...real, api: new Proxy(own, { get: (o, name: string) => o[name] ?? (list.test(name) ? rowsOf : async () => []) }) }
})
// RefreshFailure calls it too, with null or a layer of its own: only the page's own is kept
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (s: typeof state.ai) => { if (s && (s.source ?? 'base') === 'base') state.ai = s } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false, clusterNamespaces: null, namespacesOn: () => null }) }))
vi.mock('@/hooks/useCanCreate', () => ({ useWritesRefusedIn: () => () => false, useCanCreate: () => false }))
vi.mock('@/components/CreateNeedsNamespace', () => ({ CreateNeedsNamespace: () => null }))
vi.mock('@/services/useKubeWatchList', () => ({ useKubeWatchList: () => {}, LIST_GATHER_MS: 100 }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined, isPlaceholderData: false }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/components/ResourceYamlCreateDialog', () => ({ default: () => null }))
vi.mock('@/components/ui/TablePagination', () => ({ ListPager: () => null }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: null, bodyRef: null, theadRef: null, firstRowRef: null, rowsPerPage: 50 }) }))
// the first card of every list is its total
vi.mock('@/components/ui/Stat', () => ({ Stat: ({ value }: { value: ReactNode }) => createElement('i', { 'data-testid': 'stat' }, value), StatCards: () => null }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

interface Listed { screen: () => ReactElement; resource: string; file: string; cluster?: true }
const LISTS: Record<string, Listed> = {
  Services: { screen: Services, resource: 'services', file: 'network/Services.tsx' },
  Endpoints: { screen: Endpoints, resource: 'endpoints', file: 'network/Endpoints.tsx' },
  EndpointSlices: { screen: EndpointSlices, resource: 'endpointslices', file: 'network/EndpointSlices.tsx' },
  Ingresses: { screen: Ingresses, resource: 'ingresses', file: 'network/Ingresses.tsx' },
  NetworkPolicies: { screen: NetworkPolicies, resource: 'networkpolicies', file: 'network/NetworkPolicies.tsx' },
  IngressClasses: { screen: IngressClasses, resource: 'ingressclasses', file: 'network/IngressClasses.tsx', cluster: true },
  Gateways: { screen: Gateways, resource: 'gateways', file: 'gateway/Gateways.tsx' },
  HTTPRoutes: { screen: HTTPRoutes, resource: 'httproutes', file: 'gateway/HTTPRoutes.tsx' },
  GRPCRoutes: { screen: GRPCRoutes, resource: 'grpcroutes', file: 'gateway/GRPCRoutes.tsx' },
  ReferenceGrants: { screen: ReferenceGrants, resource: 'referencegrants', file: 'gateway/ReferenceGrants.tsx' },
  GatewayClasses: { screen: GatewayClasses, resource: 'gatewayclasses', file: 'gateway/GatewayClasses.tsx', cluster: true },
  BackendTLSPolicies: { screen: BackendTLSPolicies, resource: 'backendtlspolicies', file: 'gateway/backend-policies/useBackendPoliciesData.ts' },
  PersistentVolumeClaims: { screen: PersistentVolumeClaims, resource: 'persistentvolumeclaims', file: 'storage/PersistentVolumeClaims.tsx' },
  PersistentVolumes: { screen: PersistentVolumes, resource: 'persistentvolumes', file: 'storage/PersistentVolumes.tsx', cluster: true },
  StorageClasses: { screen: StorageClasses, resource: 'storageclasses', file: 'storage/StorageClasses.tsx', cluster: true },
  ConfigMaps: { screen: ConfigMaps, resource: 'configmaps', file: 'configuration/ConfigMaps.tsx' },
  Secrets: { screen: Secrets, resource: 'secrets', file: 'configuration/Secrets.tsx' },
  ServiceAccounts: { screen: ServiceAccounts, resource: 'serviceaccounts', file: 'security/ServiceAccounts.tsx' },
  Roles: { screen: Roles, resource: 'roles', file: 'security/Roles.tsx' },
  RoleBindings: { screen: RoleBindings, resource: 'rolebindings', file: 'security/RoleBindings.tsx' },
  ClusterRoles: { screen: ClusterRoles, resource: 'clusterroles', file: 'security/ClusterRoles.tsx', cluster: true },
  ClusterRoleBindings: { screen: ClusterRoleBindings, resource: 'clusterrolebindings', file: 'security/ClusterRoleBindings.tsx', cluster: true },
  ResourceClaims: { screen: ResourceClaims, resource: 'resourceclaims', file: 'gpu/ResourceClaims.tsx' },
  ResourceClaimTemplates: { screen: ResourceClaimTemplates, resource: 'resourceclaimtemplates', file: 'gpu/ResourceClaimTemplates.tsx' },
  ResourceQuotas: { screen: ResourceQuotas, resource: 'resourcequotas', file: 'cluster/ResourceQuotas.tsx' },
  LimitRanges: { screen: LimitRanges, resource: 'limitranges', file: 'cluster/LimitRanges.tsx' },
  Leases: { screen: Leases, resource: 'leases', file: 'cluster/Leases.tsx' },
  PriorityClasses: { screen: PriorityClasses, resource: 'priorityclasses', file: 'cluster/PriorityClasses.tsx', cluster: true },
  RuntimeClasses: { screen: RuntimeClasses, resource: 'runtimeclasses', file: 'cluster/RuntimeClasses.tsx', cluster: true },
  MutatingWebhookConfigurations: { screen: MutatingWebhookConfigurations, resource: 'mutatingwebhookconfigurations', file: 'cluster/MutatingWebhookConfigurations.tsx', cluster: true },
  ValidatingWebhookConfigurations: { screen: ValidatingWebhookConfigurations, resource: 'validatingwebhookconfigurations', file: 'cluster/ValidatingWebhookConfigurations.tsx', cluster: true },
  ValidatingAdmissionPolicies: { screen: ValidatingAdmissionPolicies, resource: 'validatingadmissionpolicies', file: 'cluster/AdmissionPolicies.tsx', cluster: true },
  MutatingAdmissionPolicies: { screen: MutatingAdmissionPolicies, resource: 'mutatingadmissionpolicies', file: 'cluster/AdmissionPolicies.tsx', cluster: true },
  CustomResourceDefinitions: { screen: CustomResourceDefinitions, resource: 'customresourcedefinitions', file: 'custom-resources/CustomResourceDefinitions.tsx', cluster: true },
}

const made = '2026-12-29T00:00:00Z'
const seconds = Date.parse(made) / 1000
// every field a list's row code walks over, empty
const listRow = (name: string, namespace?: string) => ({
  name, ...(namespace ? { namespace } : {}), created_at: made, type: 'x', kind: 'x', group: 'x', policy: 'x', status: 'x', state: 'x', role_ref_name: 'x', role_ref_kind: 'Role',
  addresses: [], limits: [], webhooks: [], versions: [], values: [], to: [], tls: [], ports: [], namespaces: [], items: [], ingress: [], egress: [], hosts: [],
  from: [], bindings: [], backends: [], subjects: [], rules: [], endpoints: [], conditions: [], target_refs: [], selector: {}, labels: {}, parameters: {},
  data_count: 0,
})
const app = (name: string) => ({ key: `shop/${name}`, name, namespace: 'shop', source: 'helm', count: 1 })
const named: Record<string, [number, number]> = { zweb: [0, seconds], zapi: [1, seconds], zlone: [-1, seconds] }
const members = { apps: [app('a'), app('b')], rows: { '': named, shop: named, pay: { zpay: [0, seconds] } }, none: 1, not_read: 0, read_at: made }

let shown: Mounted | undefined
async function open(el: ReactElement, at: string): Promise<Mounted> {
  state.ai = null
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  shown = await mount(createElement(MemoryRouter, { initialEntries: [at] }, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, el))))
  await shown.settle()
  return shown
}
const all = (m: Mounted, id: string): FakeNode[] => m.findAll((n) => n.attributes?.['data-testid'] === id)

beforeEach(() => {
  state.members = members
  state.asked = []
  state.ai = null
  state.refused = 0
})
afterEach(async () => {
  await shown?.unmount()
})

describe('each list the browser filters', () => {
  for (const [name, { screen: Screen, resource, cluster }] of Object.entries(LISTS)) {
    const rows = cluster
      ? [listRow('zweb'), listRow('zapi'), listRow('zlone')]
      : [listRow('zweb', 'shop'), listRow('zapi', 'shop'), listRow('zlone', 'shop'), listRow('zpay', 'pay')]
    const cases = cluster ? [['', 1]] as const : [['', 2], ['shop', 1], ['shop,pay', 2]] as const

    it(`${name}: asks nothing about applications without a filter (F3)`, async () => {
      state.rows = rows
      const m = await open(createElement(Screen), '/list')
      expect(m.text()).toContain('zapi')
      expect(state.asked).toEqual([])
      expect(state.ai).not.toBeNull()
      expect(state.ai!.data.filters.app).toBeUndefined()
      expect(state.ai!.data.application_not_read).toBeUndefined()
    })

    it(`${name}: the application choice is in the search row`, async () => {
      state.rows = rows
      const m = await open(createElement(Screen), '/list')
      const found = all(m, 'list-filter-row')
      expect(found).toHaveLength(1)
      const cells = found[0].childNodes
      expect(cells).toHaveLength(cluster ? 2 : 3)
      expect(cells[0].attributes.class).toContain(cluster ? 'lg:col-span-3' : 'lg:col-span-2')
      expect(cells[cells.length - 1].childNodes).toContain(all(m, 'app-picker')[0].parentNode)
    })

    it(`${name}: shows, counts and tells the AI the application's rows only (F10)`, async () => {
      state.rows = rows
      for (const [namespaces, count] of cases) {
        state.asked = []
        const ns = namespaces ? `&namespace=${namespaces}` : ''
        let m = await open(createElement(Screen), `/list?app=shop/a${ns}`)
        expect(m.text()).toContain('zweb')
        expect(m.text()).not.toContain('zapi')
        expect(all(m, 'stat')[0].textContent).toBe(String(count))
        expect(state.ai?.data.filters).toMatchObject({ app: 'shop/a', app_name: 'a' })
        expect(state.ai?.data.application_not_read).toBe(0)
        expect(all(m, 'app-filter-no-mark')).toHaveLength(0)
        await m.click(all(m, 'app-picker')[0])
        await m.settle()
        const option = all(m, 'app-picker-option').find((n) => n.attributes?.['data-value'] === 'shop/a')!
        expect(option.textContent).toContain(`· ${count}`)
        expect(state.asked).toEqual([resource])
        await m.unmount()
        m = await open(createElement(Screen), `/list?app=(none)${ns}`)
        expect(m.text()).toContain('zlone')
        expect(m.text()).not.toContain('zweb')
        expect(all(m, 'app-filter-no-mark')).toHaveLength(1)
        // no application's name to tell
        expect(state.ai?.data.filters).toMatchObject({ app: '(none)' })
        expect(state.ai?.data.filters.app_name).toBeUndefined()
        await m.unmount()
      }
    })

    it(`${name}: shows no table, no count and no "nothing found" when the applications are not read`, async () => {
      state.rows = rows
      state.members = Object.assign(new Error('busy'), { response: { status: 503, data: { code: 'app_filter_busy' } } })
      const m = await open(createElement(Screen), '/list?app=shop/a')
      expect(all(m, 'app-filter-failure')).toHaveLength(1)
      expect(all(m, 'stat')[0].textContent).toBe('-')
      expect(m.text()).not.toContain('zweb')
      expect(m.text()).not.toContain('No results found.')
    })
  }

  it('tells the AI how many objects the filter left out as not told', async () => {
    state.rows = [listRow('zweb', 'shop'), listRow('zlone', 'shop')]
    state.members = { ...members, rows: { shop: { zweb: [0, seconds], zlone: [-2, seconds] } }, not_read: 1 }
    for (const app of ['shop/a', '(not%20read)']) {
      const m = await open(createElement(Services), `/list?app=${app}`)
      expect(state.ai?.data.application_not_read, app).toBe(1)
      await m.unmount()
    }
  })

  const noMark = (m: Mounted) => all(m, 'app-filter-no-mark')

  it('says nothing of an application mark while the applications are read', async () => {
    state.rows = [listRow('zlone', 'shop')]
    state.members = { reading: true }
    expect(noMark(await open(createElement(Services), '/list?app=(none)'))).toHaveLength(0)
  })

  it('says nothing of an application mark over a list with no such object', async () => {
    state.rows = [listRow('zweb', 'shop')]
    expect(noMark(await open(createElement(Services), '/list?app=(none)'))).toHaveLength(0)
  })

  it('says nothing of an application mark when the list is refused or fails', async () => {
    state.rows = [listRow('zlone', 'shop')]
    for (const status of [403, 500]) {
      state.refused = status
      const m = await open(createElement(Services), '/list?app=(none)')
      expect(noMark(m), String(status)).toHaveLength(0)
      await m.unmount()
    }
  })

  it('keeps the line over the rows of an earlier answer and tells the AI the read after it failed', async () => {
    state.rows = [listRow('zlone', 'shop')]
    const m = await open(createElement(Services), '/list?app=(none)')
    expect(state.ai?.data.applications_read_failed).toBeUndefined()
    state.members = Object.assign(new Error('busy'), { response: { status: 503, data: { code: 'app_filter_busy' } } })
    await m.click(m.findAll((n) => n.attributes?.title === 'Force refresh')[0])
    await m.settle()
    expect(all(m, 'app-filter-failure')).toHaveLength(1)
    expect(noMark(m)).toHaveLength(1)
    expect(state.ai?.data.applications_read_failed).toBe(true)
  })

  it('Secrets: keeps saying why the list is refused while the filter fails too', async () => {
    state.refused = 403
    state.members = Object.assign(new Error('403'), { response: { status: 403, data: { detail: 'no' } } })
    const m = await open(createElement(Secrets), '/list?app=shop/a')
    expect(all(m, 'secrets-forbidden')).toHaveLength(1)
  })
})

describe('the lists with a filter', () => {
  const source = (file: string) => readFileSync(resolve(process.cwd(), `src/pages/${file}`), 'utf8')

  it('are every kind the server takes, and no other (F13)', () => {
    const go = readFileSync(resolve(process.cwd(), '../services/k8s-service-go/internal/k8s/app_members.go'), 'utf8')
    const server = [...go.matchAll(/^\t"(\w+)":\s+\{/gm)].map((m) => m[1])
    const workloads = ['Pods', 'Deployments', 'StatefulSets', 'DaemonSets', 'ReplicaSets', 'Jobs', 'CronJobs', 'HPAs', 'VPAs', 'PDBs']
      .map((page) => /useAppFilter\('(\w+)'/.exec(source(`workloads/${page}.tsx`))![1])
    expect([...workloads, ...Object.values(LISTS).map((l) => l.resource)].sort()).toEqual(server.sort())
  })

  it('go back to the first page with another application and read it again on Refresh (F9, F21)', () => {
    for (const { file } of Object.values(LISTS)) {
      const page = file.startsWith('gateway/backend-policies') ? source('gateway/backend-policies/BackendPoliciesPage.tsx') : source(file)
      expect(page, file).toMatch(/setCurrentPage\(1\)[\s\S]{0,40}\[[^\]]*appFilter\.app\]/)
      expect(source(file), file).toContain('appFilter.refresh(() => refreshList(')
    }
  })
})
