import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Which list screens carry the check column and what each passes the shared hook: a screen left out, a table that does
// not count the new column in its colSpan, or a window that opens before the Argo CD read ended would go unseen in the
// browser, so the sources are read.

const dir = __dirname
const src = (rel: string) => readFileSync(join(dir, rel), 'utf8')
const root = join(dir, '..', '..')

const SCREENS: Array<{ page: string; table: string; kind: string }> = [
  { page: 'Pods.tsx', table: 'pods/PodTable.tsx', kind: 'Pod' },
  { page: 'Jobs.tsx', table: 'jobs/JobTable.tsx', kind: 'Job' },
  { page: 'Deployments.tsx', table: 'deployments/DeploymentTable.tsx', kind: 'Deployment' },
  { page: 'StatefulSets.tsx', table: 'statefulsets/StatefulSetTable.tsx', kind: 'StatefulSet' },
  { page: 'DaemonSets.tsx', table: 'daemonsets/DaemonSetTable.tsx', kind: 'DaemonSet' },
]

describe('the five screens with a bulk action', () => {
  for (const { page, table, kind } of SCREENS) {
    it(`${page}: the choice is of its kind, drawn once, and cut by what the list shows`, () => {
      const s = src(page)
      expect(s).toContain(`kind: '${kind}'`)
      expect(s).toMatch(/\{(!appFilter\.failed && )?bulk\.bar\}/)
      expect(s).toContain('{bulk.dialog}')
      expect(s).toContain('bulk={bulk.column}')
      // the chat layer is told what is chosen
      expect(s).toContain('...bulk.chat')
      // the scope names the search and the namespaces: another list starts a new choice
      expect(s).toMatch(/scope: (bulkScope\(searchQuery\.trim\(\), selectedNamespaces|\[search, )/)
    })

    it(`${table}: the head box and the row box are drawn and the column counts in every colSpan`, () => {
      const t = src(table)
      expect(t).toContain('<BulkHeadCell')
      expect(t).toContain('<BulkCell')
      expect(t).toMatch(/\(bulk \? 1 : 0\)/)
      // none of the colSpans or filler counts is left at a number that leaves the new column out
      expect(t).not.toMatch(/colSpan=\{showNamespaceColumn \? 8 : 7\}/)
    })
  }

  it('Pods asks the server for the state and the label selector (so the choice is of the rows the server cut)', () => {
    const s = src('Pods.tsx')
    expect(s).toContain('state: stateFilter ?? undefined')
    expect(s).toContain('label_selector: labelSelector || undefined')
    // the page it keeps a chosen pod out of is a block: a pod is dropped as gone only when the block is the whole answer
    expect(s).toContain('complete: !!page && blockStart === 0 && page.items.length >= page.total')
    // and what is chosen belongs to the state and the selector too
    expect(s).toMatch(/scope: \[search,.*stateFilter \?\? '', labelSelector\]/)
  })

  it('the workload screens read nothing more after a run (their watch brings the change)', () => {
    for (const page of ['Jobs.tsx', 'Deployments.tsx', 'StatefulSets.tsx', 'DaemonSets.tsx']) expect(src(page)).toContain('reread: noReread')
    expect(src('Pods.tsx')).toContain("invalidateQueries({ queryKey: ['workloads', 'pods-page'] })")
  })
})

describe('the shared parts', () => {
  const hook = readFileSync(join(root, 'pages', 'useBulkList.tsx'), 'utf8')
  const dialog = readFileSync(join(root, 'components', 'bulk', 'BulkActionDialog.tsx'), 'utf8')

  it('a row in a namespace the server refuses writes in cannot be chosen, and the person without the permission has no column', () => {
    expect(hook).toContain('useWritesRefusedIn')
    expect(hook).toContain('if (held.length === 0) return null')
    expect(hook).toContain("has('resource.pod.delete')")
    expect(hook).toContain("has('resource.job.delete')")
    expect(hook).toContain('workloadActionsFor(kind, has)')
  })

  it('the window takes the choice as it was when it was opened, and what stays chosen after it is what was not done', () => {
    expect(hook).toContain('targets: sel.targets.slice()')
    expect(hook).toContain('sel.keepOnly(notDone)')
  })

  // what the window sends and says is held by BulkActionDialog.run.test.ts, which runs it
  it('the window shows the cluster with its mark', () => {
    expect(dialog).toContain('<ClusterMark')
  })

  it('the Columns menu leaves the check column out because its head holds a box (no data-col, no text)', () => {
    const bulk = readFileSync(join(root, 'components', 'bulk', 'BulkCheck.tsx'), 'utf8')
    expect(bulk).not.toContain('data-col')
  })
})
