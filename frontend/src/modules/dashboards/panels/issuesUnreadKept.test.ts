import { describe, expect, it } from 'vitest'

import type { ClusterIssue } from '@/services/api/types'
import { issuesRows } from './issuesList'
import type { IssuesOptions } from './listKinds'

describe('a list the check could not read', () => {
  it('is drawn past maxItems, beside the first maxItems problems', () => {
    const problem = (n: number) => ({ id: `p${n}`, severity: 'critical', kind: 'Pod', name: `p${n}` }) as unknown as ClusterIssue
    const unread = { id: 'c', severity: 'info', kind: 'Collector', name: 'nodes' } as unknown as ClusterIssue
    const out = issuesRows([problem(1), problem(2), problem(3), unread], { maxItems: 2 } as IssuesOptions)
    expect(out.rows.map((r) => r.id)).toEqual(['p1', 'p2', 'c'])
    expect(out.total).toBe(4)
  })
})
