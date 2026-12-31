import fs from 'node:fs'
import path from 'node:path'

import { test, expect } from '@playwright/test'

import { sidebarHrefs } from './sidebar'

// Every screen the sidebar lists has its numbers compared with the cluster (or Kubeast's own API and database), or
// says why not. A new menu entry fails here until it is placed; a screen marked as compared must be in that spec.

const sidebar = sidebarHrefs()

// where each screen's numbers are compared: a spec file whose screens list has the path, or the step that will
const WHERE: Record<string, string> = {
  '/workloads/pods': 'number-check-lists', '/workloads/deployments': 'number-check-lists', '/workloads/statefulsets': 'number-check-lists',
  '/workloads/daemonsets': 'number-check-lists', '/workloads/replicasets': 'number-check-lists', '/workloads/jobs': 'number-check-lists',
  '/workloads/cronjobs': 'number-check-lists', '/workloads/hpas': 'number-check-lists', '/workloads/pdbs': 'number-check-lists',
  '/network/services': 'number-check-lists', '/network/endpoints': 'number-check-lists', '/network/endpointslices': 'number-check-lists',
  '/network/ingresses': 'number-check-lists', '/network/networkpolicies': 'number-check-lists', '/storage?tab=pvcs': 'number-check-lists',
  '/configuration/configmaps': 'number-check-lists', '/configuration/secrets': 'number-check-lists', '/security/serviceaccounts': 'number-check-lists',
  '/security/roles': 'number-check-lists', '/security/rolebindings': 'number-check-lists', '/cluster/resourcequotas': 'number-check-lists',
  '/cluster/limitranges': 'number-check-lists',
  // cluster-scoped lists
  '/cluster/namespaces': 'number-check-lists', '/cluster/nodes': 'number-check-lists', '/storage?tab=pvs': 'number-check-lists',
  '/storage?tab=storageclasses': 'number-check-lists', '/storage?tab=volumeattachments': 'number-check-lists',
  '/network/ingressclasses': 'number-check-lists', '/cluster/priorityclasses': 'number-check-lists', '/cluster/runtimeclasses': 'number-check-lists',
  '/security/clusterroles': 'number-check-lists', '/security/clusterrolebindings': 'number-check-lists', '/cluster/leases': 'number-check-lists',
  '/cluster/mutatingwebhookconfigurations': 'number-check-lists', '/cluster/validatingwebhookconfigurations': 'number-check-lists',
  '/cluster/validatingadmissionpolicies': 'number-check-lists', '/cluster/mutatingadmissionpolicies': 'number-check-lists',
  '/custom-resources/groups': 'number-check-lists',
  // the Gateway API lists, on test2
  '/gateway/gatewayclasses': 'number-check-lists', '/gateway/gateways': 'number-check-lists', '/gateway/httproutes': 'number-check-lists',
  '/gateway/grpcroutes': 'number-check-lists', '/gateway/referencegrants': 'number-check-lists',
  '/gateway/backendtlspolicies': 'number-check-lists',
  '/custom-resources/instances': 'number-check-lists',
  // lists whose kinds self does not serve (policy kinds) or other specs expect it not to (PolicyReport): another cluster
  '/workloads/vpas': 'number-check-lists', '/security/policyreports': 'number-check-lists', '/gateway/policies': 'number-check-lists',
  '/applications': 'number-check-applications',
  // summary screens
  '/': 'number-check-dashboard', '/cluster-view': 'number-check-cluster-view', '/infra-map': 'number-check-infra-map', '/helm/releases': 'number-check-lists', '/timeline': 'number-check-timeline', '/monitoring': 'number-check-monitoring', '/cluster/search': 'number-check-search',
  '/fleet': 'number-check-fleet', '/cluster/hygiene': 'number-check-hygiene', '/cluster/resource-graph': 'number-check-graph', '/cost': 'number-check-cost',
  // the device plugin's GPUs and DCGM metrics, on test2 with fake GPUs (scripts/kind-gpu.sh)
  '/gpu/dashboard': 'number-check-gpu', '/gpu/nodes': 'number-check-gpu', '/gpu/pods': 'number-check-gpu',
  // the DRA lists, on test2 with the DRA example driver
  '/gpu/deviceclasses': 'number-check-dra', '/gpu/resourceclaims': 'number-check-dra', '/gpu/resourceclaimtemplates': 'number-check-dra',
  '/gpu/resourceslices': 'number-check-dra',
  // the GitOps lists, on test2 with hand-made CRDs and statuses (no controller)
  '/gitops/argocd': 'number-check-gitops', '/gitops/flux': 'number-check-gitops', '/gitops/rollouts': 'number-check-gitops',
  // Kubeast's own data: screen = API and database
  '/admin/users': 'number-check-admin-user-counts', '/admin/roles': 'number-check-admin-user-counts',
  '/admin/organizations': 'number-check-admin-user-counts', '/admin/clusters': 'number-check-admin-misc',
  '/admin/audit': 'number-check-admin-misc', '/admin/session-recordings': 'number-check-admin-misc', '/ai-chat': 'number-check-admin-misc',
  '/admin/ai-models': 'no counts: model settings cards; "Used for" is the API\'s used_for',
  '/admin/data-sources': 'no counts: store names and alerting settings by cluster, no totals',
  '/cluster/network-path': 'no counts: one trace result (hop states, pod names, leg results), no totals; the trace logic is checked by the Go tests in internal/k8s/network_path_test.go and internal/handler/networkpath_test.go',
  '/admin/ai-usage': 'number-check-ai-usage', '/admin/access-requests': 'number-check-access', '/admin/access-review': 'number-check-access',
  '/admin/investigations': 'number-check-ai-usage', '/alerts': 'number-check-alert-inbox',
}

test('every sidebar screen has a place in the number check', () => {
  expect(sidebar.length, 'menu entries read from the console contract').toBeGreaterThan(70)
  expect(sidebar.filter((p) => !(p in WHERE)), 'menu entries with no place').toEqual([])
  expect(Object.keys(WHERE).filter((p) => !sidebar.includes(p)), 'places for menu entries that are gone').toEqual([])
  const specs: Record<string, string> = {}
  const missing = Object.entries(WHERE).filter(([p, where]) => {
    if (!where.startsWith('number-check-')) return false
    specs[where] ??= fs.readFileSync(path.join(__dirname, `${where}.spec.ts`), 'utf8')
    return !specs[where].includes(`path: '${p}'`)
  })
  expect(missing, 'screens marked as compared that their spec does not list').toEqual([])
})
