import { describe, expect, it } from 'vitest'

import type { ClusterIssue } from '@/services/api/types'
import { NO_DRAWER_KINDS, deriveIssues, groupByTopic, issueTarget, toIssueItem } from './issues'

const rows: ClusterIssue[] = [
  { id: 'Pod/a/p', kind: 'Pod', namespace: 'a', name: 'p', severity: 'warning', topic: 'scheduling' },
  { id: 'Node/n1', kind: 'Node', name: 'n1', severity: 'critical', topic: 'node' },
  { id: 'MissingReference/a/ConfigMap/c', kind: 'MissingReference', namespace: 'a', name: 'ConfigMap/c', severity: 'critical', topic: 'missing_ref' },
  { id: 'Deployment/a/d', kind: 'Deployment', namespace: 'a', name: 'd', severity: 'warning' },
]

describe('groupByTopic', () => {
  it('groups by topic in display order, rows with none under other, severity order kept inside', () => {
    const { sortedIssues } = deriveIssues(rows, '')
    const { topics, byTopic } = groupByTopic(sortedIssues)
    expect(topics).toEqual(['scheduling', 'missing_ref', 'node', 'other'])
    expect(byTopic.other.map((i) => i.id)).toEqual(['Deployment/a/d'])
  })

  it('carries the topic from the API row', () => {
    expect(toIssueItem(rows[0]).topic).toBe('scheduling')
  })
})

describe('rows that name no object the cluster holds', () => {
  it('open no drawer', () => {
    expect(NO_DRAWER_KINDS.has('MissingReference')).toBe(true)
    expect(issueTarget(toIssueItem(rows[2]))).toBeNull()
    expect(issueTarget(toIssueItem(rows[0]))).not.toBeNull()
  })
})
