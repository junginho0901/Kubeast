import { alertRange } from '@/utils/dashboardLink'
import { scrapeLabels } from '@/utils/scrapeLabels'

// The guided checks (0.9.0): four symptoms, each a row of steps a person presses one at a time. The first step is drawn
// by the screen from the alert window's own reads and fixed words (no model, no server read); each step after it is one
// request to the server, which reads at most four queries as the person and asks the model once. The table below is the
// server's (services/ai-service/app/services/ai/guided.py): guidedPlaybooks.cases.json holds both ends to the same steps.

export type Playbook = 'latency' | 'errors' | 'saturation' | 'workload'
export const PLAYBOOKS: readonly Playbook[] = ['latency', 'errors', 'saturation', 'workload']

export const GUIDED_TOOL_PERMISSION = 'ai.tool.dashboards_guided'
export const DASHBOARD_READ_PERMISSION = 'resource.dashboard.read'
export const POD_READ_PERMISSION = 'resource.pod.read'

// The most queries one step reads on the server.
export const MAX_STEP_READS = 4

export interface StepDef {
  id: string
  // the keys the person must hold on the cluster for the step to be shown at all
  needs: readonly string[]
  // a press of it is a request to the server (and, when the reads found numbers, one model call)
  server: boolean
  // 'k8s': the request is one read of the cluster's objects as the person (k8s-service's route-check), no query and no model
  source?: 'k8s'
}

// What k8s-service's lists and details ask (the route step reads Services, HTTPRoutes, Ingresses and Gateways).
export const OBJECTS_READ_PERMISSION = 'resource.objects.read'

const FIRST: StepDef = { id: 'first', needs: [POD_READ_PERMISSION], server: false }
const server = (id: string): StepDef => ({ id, needs: [GUIDED_TOOL_PERMISSION, DASHBOARD_READ_PERMISSION], server: true })
const ROUTES: StepDef = { id: 'routes', needs: [OBJECTS_READ_PERMISSION], server: true, source: 'k8s' }

export const PLAYBOOK_STEPS: Record<Playbook, readonly StepDef[]> = {
  latency: [FIRST, server('percentiles'), server('pressure')],
  errors: [FIRST, server('rates'), ROUTES, server('restarts')],
  saturation: [FIRST, server('cpu'), server('memory')],
  workload: [FIRST, server('replicas'), server('pods')],
}

// The steps the person is shown: a step whose keys they do not hold is not drawn, and the row goes on with the others.
export function visibleSteps(playbook: Playbook, has: (perm: string) => boolean): StepDef[] {
  return PLAYBOOK_STEPS[playbook].filter((s) => s.needs.every(has))
}

const NAME = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/
export const isName = (s: string) => NAME.test(s)

// Kubernetes writes a generated name's random part from this alphabet (no vowels, no 0, 1 or 3): a Pod is its
// workload's name plus a ReplicaSet hash and a Pod suffix (Deployment), a number (StatefulSet) or a suffix (DaemonSet).
// The server's Pod selection (guided.py) holds the same three shapes, so a workload whose name begins like another's
// ("api" and "api-gateway", "node" and "node-exporter") is not mixed with it.
const SAFE = '[bcdfghjklmnpqrstvwxz2456789]'
const POD_SHAPES = [new RegExp(`^(.+)-${SAFE}{6,10}-${SAFE}{5}$`), /^(.+)-\d+$/, new RegExp(`^(.+)-${SAFE}{5}$`)]
export function podWorkload(pod: string): string {
  for (const shape of POD_SHAPES) {
    const m = shape.exec(pod)
    if (m) return m[1]
  }
  return ''
}

// The workload an alert is about: its own label when it names one, else the name of the Pod without its ReplicaSet and
// Pod suffixes. Null when none is a name the server's queries may carry.
export function workloadOf(labels: Record<string, string>): string | null {
  const direct = labels.deployment || labels.workload || labels.statefulset || labels.daemonset
  const fromPod = scrapeLabels(labels).includes('pod') ? '' : podWorkload(labels.pod ?? '')
  const name = direct || fromPod
  return name && isName(name) ? name : null
}

// The range the steps read: the one the alert's "Open in dashboards" link shows (from 15 minutes before it started, an
// hour at least), at most 120 points.
export function stepWindow(startsAt: string, resolvedAt: string | null, now: number): { start: number; end: number; step: number } {
  const r = alertRange(startsAt, resolvedAt, now) ?? { from: now - 3_600_000, to: now }
  const start = Math.floor(r.from / 1000)
  const end = Math.max(start + 60, Math.floor(r.to / 1000))
  return { start, end, step: Math.max(15, Math.ceil((end - start) / 120)) }
}

// Whether the alert window draws the guided checks at all: AI on, the alert on the cluster the console is on, a namespace
// and a workload the server's queries may carry, and at least one step the person may see.
export function guidedShown(i: { ai: string; cluster: string; alertCluster: string; namespace: string; workload: string | null; has: (perm: string) => boolean }): boolean {
  if (i.ai !== 'on' || !i.cluster || (i.alertCluster && i.alertCluster !== i.cluster)) return false
  if (!isName(i.namespace) || !i.workload) return false
  return PLAYBOOKS.some((p) => visibleSteps(p, i.has).length > 0)
}
