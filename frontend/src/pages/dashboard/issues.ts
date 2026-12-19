// Pure helpers for the Issues modal: API rows → display items, search,
// ordering (severity, then kind, then id) and the per-kind grouping.

import type { ClusterIssue } from '@/services/api/types'
import type { ResourceDetailTarget } from '@/components/ResourceDetailContext'
import { detailTarget } from '@/components/resource-detail/crDetail'
import type { IssueItem, IssueKind, IssueSeverity } from './types'

export const SEVERITY_RANK: Record<IssueSeverity, number> = { critical: 0, warning: 1, info: 2 }

// Kinds in display order; anything else follows alphabetically.
export const KIND_ORDER: IssueKind[] = [
  'Node', 'Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob',
  'HorizontalPodAutoscaler', 'PersistentVolumeClaim', 'Pod', 'MissingReference', 'Collector',
]

// Rows that name no object the cluster holds, so they open no drawer.
export const NO_DRAWER_KINDS = new Set(['Collector', 'MissingReference'])

export function kindRank(kind: IssueKind): number {
  const i = KIND_ORDER.indexOf(kind)
  return i === -1 ? KIND_ORDER.length : i
}

export function toIssueItem(issue: ClusterIssue): IssueItem {
  const subtitle = [issue.reason, issue.message].filter(Boolean).join(' · ')
  return {
    id: issue.id,
    kind: issue.kind,
    severity: issue.severity,
    title: issue.name,
    subtitle: subtitle || undefined,
    namespace: issue.namespace || undefined,
    name: issue.name,
    lastSeen: issue.last_seen,
    restarts: issue.restarts,
    failed: issue.failed,
    events: issue.events,
    apiVersion: issue.api_version,
    topic: issue.topic,
  }
}

// The drawer an issue row opens: its object, with the apiVersion an event named (a Kind two groups serve opens the
// right group's object); a Collector row (a list that failed) opens none.
export function issueTarget(issue: IssueItem): ResourceDetailTarget | null {
  if (NO_DRAWER_KINDS.has(issue.kind) || !issue.name) return null
  return detailTarget(issue.kind, issue.name, issue.namespace, issue.apiVersion)
}

export interface DerivedIssues {
  sortedIssues: IssueItem[]
  issuesByKind: Record<IssueKind, IssueItem[]>
  kinds: IssueKind[]
  // total and the severities count what the search kept; all is every issue the check found
  issuesSummary: { total: number; critical: number; warning: number; info: number; all: number }
}

export function deriveIssues(issues: ClusterIssue[] | undefined, query: string): DerivedIssues {
  const q = query.trim().toLowerCase()
  const items = (issues ?? []).map(toIssueItem).filter((it) => {
    if (!q) return true
    return [it.kind, it.severity, it.namespace, it.name, it.subtitle]
      .filter(Boolean).join(' ').toLowerCase().includes(q)
  })
  const sortedIssues = [...items].sort((a, b) =>
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    || kindRank(a.kind) - kindRank(b.kind)
    || a.kind.localeCompare(b.kind)
    || a.id.localeCompare(b.id))
  const issuesByKind: Record<IssueKind, IssueItem[]> = {}
  for (const it of sortedIssues) (issuesByKind[it.kind] ??= []).push(it)
  const kinds = Object.keys(issuesByKind).sort((a, b) => kindRank(a) - kindRank(b) || a.localeCompare(b))
  const issuesSummary = sortedIssues.reduce(
    (acc, it) => { acc.total += 1; acc[it.severity] += 1; return acc },
    { total: 0, critical: 0, warning: 0, info: 0, all: issues?.length ?? 0 },
  )
  return { sortedIssues, issuesByKind, kinds, issuesSummary }
}

// Topics in display order; a row the check gave none (the wider check off) is grouped as "other".
export const TOPIC_ORDER = ['scheduling', 'missing_ref', 'condition', 'workload', 'storage', 'autoscaling', 'node', 'other']

// The same rows grouped by what they are about instead of by kind (the wider check gives each row a topic).
export function groupByTopic(sorted: IssueItem[]): { topics: string[]; byTopic: Record<string, IssueItem[]> } {
  const byTopic: Record<string, IssueItem[]> = {}
  for (const it of sorted) (byTopic[it.topic || 'other'] ??= []).push(it)
  const rank = (t: string) => { const i = TOPIC_ORDER.indexOf(t); return i === -1 ? TOPIC_ORDER.length : i }
  const topics = Object.keys(byTopic).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  return { topics, byTopic }
}
