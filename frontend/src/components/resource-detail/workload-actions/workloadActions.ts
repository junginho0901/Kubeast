// The buttons of a Deployment, StatefulSet or DaemonSet — restart, scale and set image — as k8s-service serves them
// (workload_actions.go): each asks resource.<kind>.edit, what the AI's k8s_rollout restart, k8s_scale and
// k8s_patch_resource ask for the same kind, so a person sees the buttons where the AI may make the same change. Restart
// also opens with the role editor's Restart key, as the server's restart route and the AI's restart do.

export type WorkloadAction = 'restart' | 'scale' | 'image'

const ACTIONS: Record<string, readonly WorkloadAction[]> = {
  Deployment: ['restart', 'scale', 'image'],
  StatefulSet: ['restart', 'scale', 'image'],
  // a DaemonSet runs one pod per node: no replicas to set
  DaemonSet: ['restart', 'image'],
}

/** The actions a kind has, in the order the menu and the drawer show them; none for any other kind. */
export function workloadActionsOf(kind: string): readonly WorkloadAction[] {
  return ACTIONS[kind] ?? []
}

/** The permission every button of the kind asks. */
export function workloadEditPermission(kind: string): string {
  return `resource.${kind.toLowerCase()}.edit`
}

/** The role editor's Restart key: Restart of any of the three kinds without the kind's edit permission. */
export const WORKLOAD_RESTART_PERMISSION = 'resource.workload.restart'

/** The actions a holder sees: every one of the kind's with its edit permission, else Restart with the Restart key. */
export function workloadActionsFor(kind: string, has: (permission: string) => boolean): readonly WorkloadAction[] {
  const actions = workloadActionsOf(kind)
  if (has(workloadEditPermission(kind))) return actions
  return has(WORKLOAD_RESTART_PERMISSION) ? actions.filter((action) => action === 'restart') : []
}

export interface PodTemplateContainer {
  name: string
  image: string
  init: boolean
}

type Obj = Record<string, unknown> | null | undefined
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** The pod template's containers, init containers first as the pod starts them, as set image can name them. */
export function templateContainers(obj: Obj): PodTemplateContainer[] {
  const podSpec = rec(rec(rec(rec(obj).spec).template).spec)
  const list = (v: unknown, init: boolean) => (Array.isArray(v) ? v : [])
    .map((c) => rec(c))
    .filter((c) => typeof c.name === 'string' && c.name)
    .map((c) => ({ name: c.name as string, image: typeof c.image === 'string' ? c.image : '', init }))
  return [...list(podSpec.initContainers, true), ...list(podSpec.containers, false)]
}

/** The replicas the workload asks for now; null where the object says none (a DaemonSet) or was not read. */
export function specReplicas(obj: Obj): number | null {
  const n = rec(rec(obj).spec).replicas
  return typeof n === 'number' && Number.isInteger(n) ? n : null
}

/** Whether the Deployment is paused, which k8s-service refuses to restart as kubectl does. */
export function isPaused(obj: Obj): boolean {
  return rec(rec(obj).spec).paused === true
}

export const MAX_REPLICAS = 2147483647

/** What the replicas field holds as a count the server takes, or null: a whole number from 0, digits only. */
export function parseReplicas(text: string): number | null {
  const t = text.trim()
  if (!/^\d+$/.test(t)) return null
  const n = Number(t)
  return n <= MAX_REPLICAS ? n : null
}

/** The HorizontalPodAutoscaler whose scale target is the workload, which sets its replicas again after a scale. */
export function scalingHpa(hpas: readonly { name: string; target_ref_kind?: string; target_ref_name?: string }[] | undefined, kind: string, name: string): string | null {
  return hpas?.find((h) => h.target_ref_kind === kind && h.target_ref_name === name)?.name ?? null
}

/** What the confirm window holds when its button is pressed. */
export interface WorkloadActionState {
  action: WorkloadAction
  // the workload as just read; undefined while it is read
  object: Obj
  readError: unknown
  // Argo CD's guard refuses writes to it
  blocked: boolean
  replicas: string
  container: string
  image: string
}

/** Whether the window's button sends: the workload read, nothing refusing it, and a value that changes something. */
export function workloadActionReady(p: WorkloadActionState): boolean {
  if (!p.object || p.readError || p.blocked) return false
  if (p.action === 'restart') return !isPaused(p.object)
  if (p.action === 'scale') {
    const n = parseReplicas(p.replicas)
    return n !== null && n !== specReplicas(p.object)
  }
  const current = templateContainers(p.object).find((c) => c.name === p.container)
  return !!current && imageProblem(p.image) === null && p.image !== current.image
}

/** A key in a row's menu or on its button stays out of the row; Escape closes the open menu and focuses its button. */
export function rowMenuKey(
  e: { key: string; stopPropagation: () => void; preventDefault: () => void },
  open: boolean,
  close: () => void,
  focusButton: () => void,
): void {
  e.stopPropagation()
  if (!open || e.key !== 'Escape') return
  e.preventDefault()
  close()
  focusButton()
}

/** Whether a scroll moves an open row menu's button, and so the place the menu was put at: a scroll of the page or of a box
 * that holds the button. A scroll elsewhere (the sidebar keeping the page's entry in view while the page opens) does not. */
export function scrollMovesButton(target: EventTarget | null, button: Node | null): boolean {
  if (!button || !target || !('contains' in target) || typeof target.contains !== 'function') return false
  return (target as Node).contains(button)
}

export const IMAGE_MAX_LENGTH = 1024

/** Why the image field cannot be sent, as the server checks it, or null when it can. */
export function imageProblem(image: string): 'empty' | 'spaces' | 'long' | null {
  if (!image) return 'empty'
  if (/[\s\p{Cc}]/u.test(image)) return 'spaces'
  if (image.length > IMAGE_MAX_LENGTH) return 'long'
  return null
}
