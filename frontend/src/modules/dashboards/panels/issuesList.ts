// The checks list's rows: the console's issue check (/cluster/issues, the rows the `issues` AI tool reads as well),
// the worst first. The order is the console's Issues window: severity, then the kind's place, then the id.

import type { ClusterIssue } from '@/services/api/types'
import type { IssuesOptions, SelfShown } from './listKinds'

const SEVERITY_RANK: Record<ClusterIssue['severity'], number> = { critical: 0, warning: 1, info: 2 }

// the kinds in the console's order; any other follows alphabetically
const KIND_ORDER = ['Node', 'Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob', 'HorizontalPodAutoscaler', 'PersistentVolumeClaim', 'Pod', 'Collector']

const rankOf = (kind: string): number => {
  const i = KIND_ORDER.indexOf(kind)
  return i === -1 ? KIND_ORDER.length : i
}

export interface IssuesShown {
  rows: ClusterIssue[]
  // the rows the check found (after the severity kept), of which `rows` are the first maxItems
  total: number
  // what the check found, by severity, before the severity kept
  counts: Record<ClusterIssue['severity'], number>
}

/** The rows a checks list draws: the severity kept (a list the check could not read stays, whatever is kept), the worst first, at most maxItems, and every list the check could not read past it (the info rows the cut would drop first); the counts say what was left out. */
export function issuesRows(issues: ClusterIssue[] | undefined, opts: IssuesOptions): IssuesShown {
  const counts = { critical: 0, warning: 0, info: 0 }
  for (const i of issues ?? []) if (i.severity in counts) counts[i.severity] += 1
  const kept = (issues ?? []).filter((i) => i.severity in counts && (!opts.severity || i.severity === opts.severity || i.kind === 'Collector'))
  const sorted = [...kept].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || rankOf(a.kind) - rankOf(b.kind) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id))
  return { rows: sorted.filter((i, n) => n < opts.maxItems || i.kind === 'Collector'), total: sorted.length, counts }
}

/** What the chat is told of the panel: `items` counts the issues drawn, never a row naming a list the check could not read; those lists go beside it (before the severity kept and the cut), so that one unread list is not told as one issue, nor hidden. */
export function issuesTold(state: SelfShown, issues: ClusterIssue[] | undefined, rows: ClusterIssue[] | undefined): SelfShown {
  if (state.items === undefined) return state
  const unread = (issues ?? []).filter((i) => i.kind === 'Collector').map((i) => `${i.name}: ${i.message || i.reason || ''}`.slice(0, 200))
  return { ...state, items: (rows ?? []).filter((i) => i.kind !== 'Collector').length, ...(unread.length > 0 ? { issues_unread: unread } : {}) }
}

/** The line under a row: its reason and message, and the numbers the check gave (restarts, failed pods, events). */
export function issueDetail(i: ClusterIssue): string {
  return [i.reason, i.message].filter(Boolean).join(' · ')
}

/** A row opens the console's drawer of its object; a Collector row (a list the check could not read) has no object. */
export const issueOpens = (i: ClusterIssue): boolean => i.kind !== 'Collector' && !!i.name
