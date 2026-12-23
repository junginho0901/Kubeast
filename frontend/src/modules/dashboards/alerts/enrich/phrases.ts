import type { EnrichKind } from './kinds'
import { aboutContainer, nodeProblem, type ContainerFact, type JobFact, type NodeFact, type PodFact } from './facts'
import { formatMemory } from './quantity'

// The words of the alert window's context, in one place (the panel draws them; the guided checks' first step reads the
// same function): what an alert name means, what to do first, and one line about the object's state now. All of it
// is worked out from the alert name and the reads' answers, with no model call. The sentences are the catalog's
// (dashboards.alertEnrich.*); this file only chooses which and with what.

const P = 'dashboards.alertEnrich'

export type Translate = (key: string, options?: Record<string, unknown>) => string

export interface StateLine { key: string; params: Record<string, string | number> }

export const meaningKey = (kind: EnrichKind): string => `${P}.meaning.${kind}`
export const actionKey = (kind: EnrichKind): string => `${P}.action.${kind}`

// What the reads said about the object. `gone` is set instead of the facts when the object is not in the cluster now.
export type StateFacts =
  | { kind: 'crashLoop' | 'oom' | 'imagePull'; pod: PodFact; containerLabel: string }
  | { kind: 'notReady'; node: NodeFact }
  | { kind: 'jobFailed'; job: JobFact }

const isOom = (c: ContainerFact) => c.lastReason === 'OOMKilled' || c.reason === 'OOMKilled'
const pullReasons = ['ImagePullBackOff', 'ErrImagePull', 'InvalidImageName', 'ErrImageNeverPull']

// The container each kind is about: the one whose state fits, the labeled one first.
export function containerOf(kind: 'crashLoop' | 'oom' | 'imagePull', pod: PodFact, label: string): ContainerFact | null {
  const fits = (c: ContainerFact) => (kind === 'oom' ? isOom(c) : kind === 'imagePull' ? pullReasons.includes(c.reason) : c.reason === 'CrashLoopBackOff')
  const named = pod.containers.find((c) => c.name === label)
  if (named && fits(named)) return named
  return pod.containers.find(fits) ?? (kind === 'crashLoop' ? aboutContainer(pod, label) : null)
}

// The one line about the object's state now; the line says so when the object no longer shows what the alert named.
export function stateLine(facts: StateFacts): StateLine {
  if (facts.kind === 'notReady') {
    const node = facts.node
    const bad = nodeProblem(node)
    if (!bad) return { key: `${P}.state.nodeReady`, params: { node: node.name } }
    return { key: `${P}.state.nodeNotReady`, params: { node: node.name, status: node.status || bad.status, type: bad.type, value: bad.status, reason: bad.reason || '-' } }
  }
  if (facts.kind === 'jobFailed') {
    const job = facts.job
    const base = { job: job.name, failed: job.failed, succeeded: job.succeeded, active: job.active, limit: job.backoffLimit ?? '-' }
    if (job.failure) return { key: `${P}.state.jobFailedWhy`, params: { ...base, reason: job.failure.reason || '-' } }
    if (job.failed > 0 && job.active === 0 && job.succeeded === 0) return { key: `${P}.state.jobFailed`, params: base }
    return { key: `${P}.state.jobNone`, params: base }
  }
  const { pod, kind } = facts
  const c = containerOf(kind, pod, facts.containerLabel)
  const restarts = pod.containers.reduce((n, x) => n + x.restarts, 0)
  if (!c) {
    if (kind === 'oom') return { key: `${P}.state.oomNone`, params: { pod: pod.name, restarts } }
    return { key: `${P}.state.imagePullNone`, params: { pod: pod.name } }
  }
  if (kind === 'imagePull') return { key: `${P}.state.imagePull`, params: { pod: pod.name, container: c.name, reason: c.reason } }
  if (kind === 'oom') {
    const params = { pod: pod.name, container: c.name, code: c.lastExitCode ?? '-', restarts: c.restarts, limit: c.limitMemory === null ? '-' : formatMemory(c.limitMemory) }
    return { key: c.limitMemory === null ? `${P}.state.oom` : `${P}.state.oomLimit`, params }
  }
  if (c.reason === 'CrashLoopBackOff') {
    const params = { pod: pod.name, container: c.name, restarts: c.restarts, code: c.lastExitCode ?? '-', lastReason: c.lastReason || '-' }
    return { key: c.lastExitCode === null ? `${P}.state.crashLoop` : `${P}.state.crashLoopExit`, params }
  }
  return { key: `${P}.state.crashLoopNow`, params: { pod: pod.name, container: c.name, state: c.state, restarts: c.restarts } }
}

// The pod or node or job the alert named is not in the cluster now.
export function goneLine(what: 'pod' | 'node' | 'job', name: string): StateLine {
  return { key: `${P}.state.gone.${what}`, params: { name } }
}

export interface AlertPhrases { meaning: string; action: string; state: string | null }

// The three texts of an alert's context in the viewer's language. `state` is null while the reads have not answered
// or answered nothing usable.
export function alertPhrases(t: Translate, kind: EnrichKind, state: StateLine | null): AlertPhrases {
  return {
    meaning: t(meaningKey(kind)),
    action: t(actionKey(kind)),
    state: state ? t(state.key, state.params) : null,
  }
}
