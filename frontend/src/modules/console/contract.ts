import {
  Activity,
  BellRing,
  Bot,
  Building2,
  ChartColumn,
  ClipboardCheck,
  Cloud,
  Coins,
  Database,
  FileCode,
  FileSearch,
  Film,
  Gauge,
  GitBranch,
  GitMerge,
  History,
  Hourglass,
  IdCard,
  Info,
  Layers,
  Box,
  LayoutDashboard,
  MemoryStick,
  MessageSquare,
  Microchip,
  Route,
  Rocket,
  ScrollText,
  Search,
  ShieldAlert,
  ShieldCheck,
  Users,
  Waypoints,
  LayoutGrid,
  Siren,
} from '@/components/ui/icons'

import { lazy } from 'react'

import { KIND_ICONS as K } from '@/components/kindIcons'
import type { MenuItem, ModuleContract } from '@/modules/contract'
import { readsHygiene } from '@/utils/adminAccess'
import { MOVED_SCREENS } from '@/utils/movedScreens'

// The Storage page lists one kind at a time by its tab (?tab=), pvcs when none is named.
export function storageTabMatch(tab: string, pathname: string, search: string): boolean {
  if (!pathname.startsWith('/storage')) return false
  const current = new URLSearchParams(search).get('tab') || 'pvcs'
  return current === tab
}

// Each entry's order is its place, in steps of ten so one can go between two.
function inOrder(items: Omit<MenuItem, 'order'>[]): MenuItem[] {
  return items.map((item, i) => ({ ...item, order: (i + 1) * 10 }))
}

// The pages of the routes below, each a chunk of its own fetched on the first visit.
const Dashboard = lazy(() => import('@/pages/Dashboard'))
const ClusterView = lazy(() => import('@/pages/ClusterView'))
const Fleet = lazy(() => import('@/pages/Fleet'))
const InfraMap = lazy(() => import('@/pages/InfraMap'))
const Monitoring = lazy(() => import('@/pages/Monitoring'))
const AlertInbox = lazy(() => import('@/pages/alerts/AlertInbox'))
const Cost = lazy(() => import('@/pages/Cost'))
const AIChat = lazy(() => import('@/pages/AIChat'))
const ResourceGraph = lazy(() => import('@/pages/ResourceGraph'))
const Applications = lazy(() => import('@/pages/applications/Applications'))
const ApplicationView = lazy(() => import('@/pages/applications/ApplicationView'))
const NetworkPath = lazy(() => import('@/pages/NetworkPath'))
const Timeline = lazy(() => import('@/pages/Timeline'))
const AdvancedSearch = lazy(() => import('@/pages/AdvancedSearch'))
const Namespaces = lazy(() => import('@/pages/Namespaces'))
const ClusterNodes = lazy(() => import('@/pages/ClusterNodes'))
const PriorityClasses = lazy(() => import('@/pages/cluster/PriorityClasses'))
const RuntimeClasses = lazy(() => import('@/pages/cluster/RuntimeClasses'))
const MutatingWebhookConfigurations = lazy(() => import('@/pages/cluster/MutatingWebhookConfigurations'))
const ValidatingWebhookConfigurations = lazy(() => import('@/pages/cluster/ValidatingWebhookConfigurations'))
const ValidatingAdmissionPolicies = lazy(() => import('@/pages/cluster/ValidatingAdmissionPolicies'))
const MutatingAdmissionPolicies = lazy(() => import('@/pages/cluster/MutatingAdmissionPolicies'))
const ClusterHygiene = lazy(() => import('@/pages/admin/ClusterHygiene'))
const Pods = lazy(() => import('@/pages/workloads/Pods'))
const Deployments = lazy(() => import('@/pages/workloads/Deployments'))
const StatefulSets = lazy(() => import('@/pages/workloads/StatefulSets'))
const DaemonSets = lazy(() => import('@/pages/workloads/DaemonSets'))
const ReplicaSets = lazy(() => import('@/pages/workloads/ReplicaSets'))
const Jobs = lazy(() => import('@/pages/workloads/Jobs'))
const CronJobs = lazy(() => import('@/pages/workloads/CronJobs'))
const HPAs = lazy(() => import('@/pages/workloads/HPAs'))
const VPAs = lazy(() => import('@/pages/workloads/VPAs'))
const PDBs = lazy(() => import('@/pages/workloads/PDBs'))
const Storage = lazy(() => import('@/pages/Storage'))
const Services = lazy(() => import('@/pages/network/Services'))
const Endpoints = lazy(() => import('@/pages/network/Endpoints'))
const EndpointSlices = lazy(() => import('@/pages/network/EndpointSlices'))
const Ingresses = lazy(() => import('@/pages/network/Ingresses'))
const IngressClasses = lazy(() => import('@/pages/network/IngressClasses'))
const NetworkPolicies = lazy(() => import('@/pages/network/NetworkPolicies'))
const Gateways = lazy(() => import('@/pages/gateway/Gateways'))
const GatewayClasses = lazy(() => import('@/pages/gateway/GatewayClasses'))
const HTTPRoutes = lazy(() => import('@/pages/gateway/HTTPRoutes'))
const GRPCRoutes = lazy(() => import('@/pages/gateway/GRPCRoutes'))
const ReferenceGrants = lazy(() => import('@/pages/gateway/ReferenceGrants'))
const BackendTLSPolicies = lazy(() => import('@/pages/gateway/BackendTLSPolicies'))
const GatewayPolicies = lazy(() => import('@/pages/gateway/Policies'))
const GPUDashboard = lazy(() => import('@/pages/gpu/GPUDashboard'))
const GPUNodes = lazy(() => import('@/pages/gpu/GPUNodes'))
const GPUPods = lazy(() => import('@/pages/gpu/GPUPods'))
const DeviceClasses = lazy(() => import('@/pages/gpu/DeviceClasses'))
const ResourceClaims = lazy(() => import('@/pages/gpu/ResourceClaims'))
const ResourceClaimTemplates = lazy(() => import('@/pages/gpu/ResourceClaimTemplates'))
const ResourceSlices = lazy(() => import('@/pages/gpu/ResourceSlices'))
const ServiceAccounts = lazy(() => import('@/pages/security/ServiceAccounts'))
const Roles = lazy(() => import('@/pages/security/Roles'))
const ClusterRoles = lazy(() => import('@/pages/security/ClusterRoles'))
const RoleBindings = lazy(() => import('@/pages/security/RoleBindings'))
const ClusterRoleBindings = lazy(() => import('@/pages/security/ClusterRoleBindings'))
const PolicyReports = lazy(() => import('@/pages/security/PolicyReports'))
const ConfigMaps = lazy(() => import('@/pages/configuration/ConfigMaps'))
const Secrets = lazy(() => import('@/pages/configuration/Secrets'))
const ResourceQuotas = lazy(() => import('@/pages/cluster/ResourceQuotas'))
const LimitRanges = lazy(() => import('@/pages/cluster/LimitRanges'))
const Leases = lazy(() => import('@/pages/cluster/Leases'))
const HelmReleasesPage = lazy(() => import('@/pages/helm/Releases'))
const HelmReleaseDetailPage = lazy(() => import('@/pages/helm/ReleaseDetail'))
const GitopsPage = lazy(() => import('@/pages/gitops/GitopsPage'))
const CustomResourceInstances = lazy(() => import('@/pages/custom-resources/CustomResourceInstances'))
const CustomResourceDefinitions = lazy(() => import('@/pages/custom-resources/CustomResourceDefinitions'))
const AdminClusters = lazy(() => import('@/pages/admin/Clusters'))
const AdminDataSources = lazy(() => import('@/pages/admin/DataSources'))
const AdminUsers = lazy(() => import('@/pages/AdminUsers'))
const AdminRoles = lazy(() => import('@/pages/AdminRoles'))
const AdminAccessRequests = lazy(() => import('@/pages/admin/AccessRequests'))
const AdminAccessReview = lazy(() => import('@/pages/admin/AccessReview'))
const AdminOrganizations = lazy(() => import('@/pages/AdminOrganizations'))
const AdminAIModels = lazy(() => import('@/pages/AdminAIModels'))
const AdminAudit = lazy(() => import('@/pages/AdminAudit'))
const AdminSessionRecordings = lazy(() => import('@/pages/admin/SessionRecordings'))
const AdminAIUsage = lazy(() => import('@/pages/AdminAIUsage'))
const AdminInvestigations = lazy(() => import('@/pages/admin/Investigations'))

// console: every feature Kubeast has today, always on.
export const consoleModule: ModuleContract = {
  name: 'console',
  stage: 'stable',
  alwaysOn: true,
  enabledByDefault: true,
  menus: [
    {
      id: 'core',
      label: 'nav.core',
      order: 10,
      requiredPermission: 'menu.dashboard',
      items: inOrder([
        { label: 'nav.dashboard', href: '/', icon: LayoutDashboard, exact: true },
        { label: 'nav.clusterView', href: '/cluster-view', icon: Layers },
        { label: 'nav.fleet', defaultLabel: 'Fleet', href: '/fleet', icon: Cloud, testId: 'nav-fleet', when: 'fleet' },
        { label: 'nav.infraMap', defaultLabel: 'Infra Map', href: '/infra-map', icon: Box, beta: true },
        { label: 'nav.monitoring', href: '/monitoring', icon: Activity },
        { label: 'nav.alerts', defaultLabel: 'Alerts', href: '/alerts', icon: BellRing, testId: 'nav-alerts', when: 'alerts' },
        { label: 'nav.cost', href: '/cost', icon: Coins, when: 'cost' },
        { label: 'nav.aiChat', href: '/ai-chat', icon: MessageSquare, when: 'ai' },
        { label: 'nav.applications', defaultLabel: 'Applications', href: '/applications', icon: LayoutGrid },
        { label: 'nav.resourceGraph', href: '/cluster/resource-graph', icon: Waypoints },
        { label: 'nav.networkPath', defaultLabel: 'Network Path', href: '/cluster/network-path', icon: Route, when: 'networkPath' },
        { label: 'nav.timeline', href: '/timeline', icon: History },
        { label: 'nav.advancedSearch', href: '/cluster/search', icon: Search, beta: true },
      ]),
    },
    {
      id: 'cluster',
      label: 'nav.cluster',
      order: 20,
      requiredPermission: 'menu.cluster',
      items: inOrder([
        { label: 'nav.namespaces', href: '/cluster/namespaces', icon: K.Namespace },
        { label: 'nav.nodes', href: '/cluster/nodes', icon: K.Node },
        { label: 'nav.priorityClasses', href: '/cluster/priorityclasses', icon: K.PriorityClass },
        { label: 'nav.runtimeClasses', href: '/cluster/runtimeclasses', icon: K.RuntimeClass },
        { label: 'nav.mutatingWebhooks', href: '/cluster/mutatingwebhookconfigurations', icon: K.MutatingWebhookConfiguration },
        { label: 'nav.validatingWebhooks', href: '/cluster/validatingwebhookconfigurations', icon: K.ValidatingWebhookConfiguration },
        { label: 'nav.validatingAdmissionPolicies', href: '/cluster/validatingadmissionpolicies', icon: K.ValidatingAdmissionPolicy },
        { label: 'nav.mutatingAdmissionPolicies', href: '/cluster/mutatingadmissionpolicies', icon: K.MutatingAdmissionPolicy },
        { label: 'nav.clusterHygiene', defaultLabel: 'Cluster Hygiene', href: '/cluster/hygiene', icon: ShieldCheck, testId: 'nav-cluster-hygiene', ownKey: true, when: 'hygiene' },
      ]),
    },
    {
      id: 'workloads',
      label: 'nav.workloads',
      order: 30,
      requiredPermission: 'menu.workloads',
      items: inOrder([
        { label: 'nav.pods', href: '/workloads/pods', icon: K.Pod },
        { label: 'nav.deployments', href: '/workloads/deployments', icon: K.Deployment },
        { label: 'nav.statefulSets', href: '/workloads/statefulsets', icon: K.StatefulSet },
        { label: 'nav.daemonSets', href: '/workloads/daemonsets', icon: K.DaemonSet },
        { label: 'nav.replicaSets', href: '/workloads/replicasets', icon: K.ReplicaSet },
        { label: 'nav.jobs', href: '/workloads/jobs', icon: K.Job },
        { label: 'nav.cronJobs', href: '/workloads/cronjobs', icon: K.CronJob },
        { label: 'nav.hpas', href: '/workloads/hpas', icon: K.HorizontalPodAutoscaler },
        { label: 'nav.vpas', href: '/workloads/vpas', icon: K.VerticalPodAutoscaler },
        { label: 'nav.pdbs', href: '/workloads/pdbs', icon: K.PodDisruptionBudget },
      ]),
    },
    {
      id: 'storage',
      label: 'nav.storage',
      order: 40,
      requiredPermission: 'menu.storage',
      items: inOrder([
        { label: 'nav.pvcs', href: '/storage?tab=pvcs', icon: K.PersistentVolumeClaim, match: (pathname, search) => storageTabMatch('pvcs', pathname, search) },
        { label: 'nav.pvs', href: '/storage?tab=pvs', icon: K.PersistentVolume, match: (pathname, search) => storageTabMatch('pvs', pathname, search) },
        { label: 'nav.storageClasses', href: '/storage?tab=storageclasses', icon: K.StorageClass, match: (pathname, search) => storageTabMatch('storageclasses', pathname, search) },
        { label: 'nav.volumeAttachments', href: '/storage?tab=volumeattachments', icon: K.VolumeAttachment, match: (pathname, search) => storageTabMatch('volumeattachments', pathname, search) },
      ]),
    },
    {
      id: 'network',
      label: 'nav.network',
      order: 50,
      requiredPermission: 'menu.network',
      items: inOrder([
        { label: 'nav.services', href: '/network/services', icon: K.Service },
        { label: 'nav.endpoints', href: '/network/endpoints', icon: K.Endpoints },
        { label: 'nav.endpointSlices', href: '/network/endpointslices', icon: K.EndpointSlice },
        { label: 'nav.ingresses', href: '/network/ingresses', icon: K.Ingress },
        { label: 'nav.ingressClasses', href: '/network/ingressclasses', icon: K.IngressClass },
        { label: 'nav.networkPolicies', href: '/network/networkpolicies', icon: K.NetworkPolicy },
      ]),
    },
    {
      id: 'gateway',
      label: 'nav.gateway',
      order: 60,
      requiredPermission: 'menu.gateway',
      beta: true,
      items: inOrder([
        { label: 'nav.gateways', href: '/gateway/gateways', icon: K.Gateway },
        { label: 'nav.gatewayClasses', href: '/gateway/gatewayclasses', icon: K.GatewayClass },
        { label: 'nav.httpRoutes', href: '/gateway/httproutes', icon: K.HTTPRoute },
        { label: 'nav.grpcRoutes', href: '/gateway/grpcroutes', icon: K.GRPCRoute },
        { label: 'nav.referenceGrants', href: '/gateway/referencegrants', icon: K.ReferenceGrant },
        { label: 'nav.backendTlsPolicies', href: '/gateway/backendtlspolicies', icon: K.BackendTLSPolicy },
        { label: 'nav.policies', href: '/gateway/policies', icon: ScrollText },
      ]),
    },
    {
      id: 'gpu',
      label: 'nav.gpu',
      order: 70,
      requiredPermission: 'menu.gpu',
      beta: true,
      items: inOrder([
        { label: 'nav.gpuDashboard', href: '/gpu/dashboard', icon: Gauge },
        { label: 'nav.gpuNodes', href: '/gpu/nodes', icon: MemoryStick },
        { label: 'nav.gpuPods', href: '/gpu/pods', icon: Microchip },
        { label: 'nav.deviceClasses', href: '/gpu/deviceclasses', icon: K.DeviceClass },
        { label: 'nav.resourceClaims', href: '/gpu/resourceclaims', icon: K.ResourceClaim },
        { label: 'nav.resourceClaimTemplates', href: '/gpu/resourceclaimtemplates', icon: K.ResourceClaimTemplate },
        { label: 'nav.resourceSlices', href: '/gpu/resourceslices', icon: K.ResourceSlice },
      ]),
    },
    {
      id: 'security',
      label: 'nav.security',
      order: 80,
      requiredPermission: 'menu.security',
      items: inOrder([
        { label: 'nav.serviceAccounts', href: '/security/serviceaccounts', icon: K.ServiceAccount },
        { label: 'nav.roles', href: '/security/roles', icon: K.Role },
        { label: 'nav.clusterRoles', href: '/security/clusterroles', icon: K.ClusterRole },
        { label: 'nav.roleBindings', href: '/security/rolebindings', icon: K.RoleBinding },
        { label: 'nav.clusterRoleBindings', href: '/security/clusterrolebindings', icon: K.ClusterRoleBinding },
        { label: 'nav.policyReports', href: '/security/policyreports', icon: ShieldAlert, when: 'policyReports' },
      ]),
    },
    {
      id: 'configuration',
      label: 'nav.configuration',
      order: 90,
      requiredPermission: 'menu.configuration',
      items: inOrder([
        { label: 'nav.configMaps', href: '/configuration/configmaps', icon: K.ConfigMap },
        { label: 'nav.secrets', href: '/configuration/secrets', icon: K.Secret },
        { label: 'nav.resourceQuotas', href: '/cluster/resourcequotas', icon: K.ResourceQuota },
        { label: 'nav.limitRanges', href: '/cluster/limitranges', icon: K.LimitRange },
        { label: 'nav.leases', href: '/cluster/leases', icon: K.Lease },
      ]),
    },
    {
      id: 'helm',
      label: 'nav.helm',
      order: 100,
      requiredPermission: 'menu.helm',
      items: inOrder([
        { label: 'nav.helmReleases', href: '/helm/releases', icon: K.HelmRelease },
      ]),
    },
    {
      // read-only lists of the Git delivery tools' objects, between Helm and Custom Resources; the cluster's own menu key, since a new one would need giving to every role again
      id: 'gitops',
      label: 'nav.gitops',
      order: 105,
      requiredPermission: 'menu.cluster',
      items: inOrder([
        { label: 'nav.argocd', defaultLabel: 'Argo CD', href: '/gitops/argocd', icon: GitBranch },
        { label: 'nav.flux', defaultLabel: 'Flux', href: '/gitops/flux', icon: GitMerge },
        { label: 'nav.rollouts', defaultLabel: 'Rollouts', href: '/gitops/rollouts', icon: Rocket },
      ]),
    },
    {
      id: 'customResources',
      label: 'nav.customResources',
      order: 110,
      requiredPermission: 'menu.cluster',
      items: inOrder([
        { label: 'nav.customInstances', href: '/custom-resources/instances', icon: K.CustomResourceInstance },
        { label: 'nav.customGroups', href: '/custom-resources/groups', icon: K.CustomResourceDefinition },
      ]),
    },
    {
      id: 'admin',
      label: 'nav.admin',
      order: 120,
      adminOnly: true,
      items: inOrder([
        { label: 'nav.clusters', defaultLabel: 'Clusters', href: '/admin/clusters', icon: Cloud },
        { label: 'nav.dataSources', defaultLabel: 'Data sources', href: '/admin/data-sources', icon: Database, testId: 'nav-data-sources', when: 'alertTargets' },
        { label: 'nav.userManagement', href: '/admin/users', icon: Users },
        { label: 'nav.roleManagement', href: '/admin/roles', icon: IdCard },
        { label: 'nav.accessRequests', defaultLabel: 'Access Requests', href: '/admin/access-requests', icon: Hourglass, badge: 'pendingAccessRequests', testId: 'nav-access-requests', when: 'accessRequests' },
        { label: 'nav.accessReview', defaultLabel: 'Access Review', href: '/admin/access-review', icon: ClipboardCheck, testId: 'nav-access-review', when: 'accessReview' },
        { label: 'nav.organizations', href: '/admin/organizations', icon: Building2 },
        { label: 'nav.aiModels', href: '/admin/ai-models', icon: Bot, when: 'ai' },
        { label: 'nav.auditLogs', href: '/admin/audit', icon: FileSearch },
        { label: 'nav.sessionRecordings', defaultLabel: 'Session Recordings', href: '/admin/session-recordings', icon: Film, testId: 'nav-session-recordings' },
        { label: 'nav.aiUsage', href: '/admin/ai-usage', icon: ChartColumn, when: 'ai' },
        { label: 'nav.investigations', defaultLabel: 'Investigations', href: '/admin/investigations', icon: Siren, testId: 'nav-investigations', when: 'investigations' },
      ]),
    },
  ],
  routes: [
    { path: '', page: Dashboard },
    { path: 'cluster-view', page: ClusterView },
    { path: 'fleet', page: Fleet },
    { path: 'infra-map', page: InfraMap },
    { path: 'monitoring', page: Monitoring },
    { path: 'alerts', page: AlertInbox },
    { path: 'cost', page: Cost },
    { path: 'ai-chat', page: AIChat, ai: true },
    { path: 'applications', page: Applications },
    { path: 'applications/view', page: ApplicationView },
    { path: 'cluster/resource-graph', page: ResourceGraph },
    { path: 'cluster/network-path', page: NetworkPath },
    { path: 'timeline', page: Timeline },
    { path: 'cluster/search', page: AdvancedSearch },
    { path: 'cluster/namespaces', page: Namespaces },
    { path: 'cluster/nodes', page: ClusterNodes },
    { path: 'cluster/priorityclasses', page: PriorityClasses },
    { path: 'cluster/runtimeclasses', page: RuntimeClasses },
    { path: 'cluster/mutatingwebhookconfigurations', page: MutatingWebhookConfigurations },
    { path: 'cluster/validatingwebhookconfigurations', page: ValidatingWebhookConfigurations },
    { path: 'cluster/validatingadmissionpolicies', page: ValidatingAdmissionPolicies },
    { path: 'cluster/mutatingadmissionpolicies', page: MutatingAdmissionPolicies },
    // the report reads the whole cluster: a grant limited to namespaces holding its key goes where a refused page goes
    { path: 'cluster/hygiene', page: ClusterHygiene, admin: true, allows: ({ has, clusterNamespaces }) => readsHygiene(has, clusterNamespaces) },
    { path: 'workloads/pods', page: Pods },
    { path: 'workloads/deployments', page: Deployments },
    { path: 'workloads/statefulsets', page: StatefulSets },
    { path: 'workloads/daemonsets', page: DaemonSets },
    { path: 'workloads/replicasets', page: ReplicaSets },
    { path: 'workloads/jobs', page: Jobs },
    { path: 'workloads/cronjobs', page: CronJobs },
    { path: 'workloads/hpas', page: HPAs },
    { path: 'workloads/vpas', page: VPAs },
    { path: 'workloads/pdbs', page: PDBs },
    // one page for the four kinds of the group, by its tab
    { path: 'storage', page: Storage },
    { path: 'network/services', page: Services },
    { path: 'network/endpoints', page: Endpoints },
    { path: 'network/endpointslices', page: EndpointSlices },
    { path: 'network/ingresses', page: Ingresses },
    { path: 'network/ingressclasses', page: IngressClasses },
    { path: 'network/networkpolicies', page: NetworkPolicies },
    { path: 'gateway/gateways', page: Gateways },
    { path: 'gateway/gatewayclasses', page: GatewayClasses },
    { path: 'gateway/httproutes', page: HTTPRoutes },
    { path: 'gateway/grpcroutes', page: GRPCRoutes },
    { path: 'gateway/referencegrants', page: ReferenceGrants },
    { path: 'gateway/backendtlspolicies', page: BackendTLSPolicies },
    { path: 'gateway/policies', page: GatewayPolicies },
    { path: 'gpu/dashboard', page: GPUDashboard },
    { path: 'gpu/nodes', page: GPUNodes },
    { path: 'gpu/pods', page: GPUPods },
    { path: 'gpu/deviceclasses', page: DeviceClasses },
    { path: 'gpu/resourceclaims', page: ResourceClaims },
    { path: 'gpu/resourceclaimtemplates', page: ResourceClaimTemplates },
    { path: 'gpu/resourceslices', page: ResourceSlices },
    { path: 'security/serviceaccounts', page: ServiceAccounts },
    { path: 'security/roles', page: Roles },
    { path: 'security/clusterroles', page: ClusterRoles },
    { path: 'security/rolebindings', page: RoleBindings },
    { path: 'security/clusterrolebindings', page: ClusterRoleBindings },
    { path: 'security/policyreports', page: PolicyReports },
    { path: 'configuration/configmaps', page: ConfigMaps },
    { path: 'configuration/secrets', page: Secrets },
    { path: 'cluster/resourcequotas', page: ResourceQuotas },
    { path: 'cluster/limitranges', page: LimitRanges },
    { path: 'cluster/leases', page: Leases },
    { path: 'helm/releases', page: HelmReleasesPage },
    { path: 'helm/releases/:namespace/:name', page: HelmReleaseDetailPage },
    { path: 'gitops/argocd', page: GitopsPage },
    { path: 'gitops/flux', page: GitopsPage },
    { path: 'gitops/rollouts', page: GitopsPage },
    { path: 'custom-resources/instances', page: CustomResourceInstances },
    { path: 'custom-resources/groups', page: CustomResourceDefinitions },
    { path: 'admin/clusters', page: AdminClusters, admin: true },
    { path: 'admin/data-sources', page: AdminDataSources, admin: true },
    { path: 'admin/users', page: AdminUsers, admin: true },
    { path: 'admin/roles', page: AdminRoles, admin: true },
    { path: 'admin/access-requests', page: AdminAccessRequests, admin: true },
    { path: 'admin/access-review', page: AdminAccessReview, admin: true },
    { path: 'admin/organizations', page: AdminOrganizations, admin: true },
    { path: 'admin/ai-models', page: AdminAIModels, admin: true, ai: true },
    { path: 'admin/audit', page: AdminAudit, admin: true },
    { path: 'admin/session-recordings', page: AdminSessionRecordings, admin: true },
    { path: 'admin/ai-usage', page: AdminAIUsage, admin: true, ai: true },
    { path: 'admin/investigations', page: AdminInvestigations, admin: true, ai: true },
  ],
  redirects: [
    { path: 'namespaces', to: '/cluster/namespaces', keepQuery: true },
    { path: 'resources/:namespace', to: '/workloads/pods' },
    // the per-namespace topology screen's links open the Resource Graph on that namespace
    { path: 'topology/:namespace', to: ({ namespace = '' }) => `/cluster/resource-graph?namespace=${encodeURIComponent(namespace)}` },
    { path: 'network/:namespace', to: '/network/services' },
    { path: MOVED_SCREENS.nodeShell.from, to: MOVED_SCREENS.nodeShell.to, keepQuery: true },
    { path: MOVED_SCREENS.clusterHygiene.from, to: MOVED_SCREENS.clusterHygiene.to, keepQuery: true },
  ],
  // the drawer draws these two itself (ResourceDetailDrawer)
  drawerTabs: [
    { id: 'info', label: 'common.info', defaultLabel: 'Info', icon: Info, order: 10 },
    { id: 'yaml', defaultLabel: 'YAML', icon: FileCode, order: 20 },
  ],
}
