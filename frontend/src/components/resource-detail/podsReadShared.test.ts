import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import '@/i18n'
import { PodsReadNote } from './PodsReadNote'
import { useNamespacePodTable } from './useNamespacePodTable'
import { drawerPodsKey, podsCount } from './useServerPods'

// The one place that says what a drawer's pod read did: the table hook's `unread` and `error`, drawn by PodsReadNote and
// counted by podsCount. A window of its own drawing is held to using them.

vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/services/useKubeWatchList', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/services/useKubeWatchList')>()), useKubeWatchList: () => undefined }))

const WHOLE = ['pods-of-x']
const FILTER = { namespace: 'ns', config_map: 'x' }
const http = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { detail: `read said ${status}` } } })

function Table() {
  const t = useNamespacePodTable({ enabled: true, namespace: 'ns', filter: { config_map: 'x' }, queryKey: WHOLE, keeps: () => true })
  return createElement(Fragment, null,
    createElement('h2', null, `Pods (${podsCount(t)})`),
    createElement(PodsReadNote, { pods: t }),
    t.unread ? null : createElement('p', null, t.total === 0 ? 'NONE' : `ROWS ${t.total}`))
}

function draw(seed: { page?: unknown; pageError?: unknown; whole?: unknown; wholeError?: unknown }): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  const key = drawerPodsKey(FILTER, 1, 10)
  if (seed.page !== undefined) qc.setQueryData(key, seed.page)
  if (seed.whole !== undefined) qc.setQueryData(WHOLE, seed.whole)
  if (seed.pageError !== undefined) qc.getQueryCache().build(qc, { queryKey: key }).setState({ status: 'error', error: seed.pageError, data: seed.page, fetchStatus: 'idle' } as never)
  if (seed.wholeError !== undefined) qc.getQueryCache().build(qc, { queryKey: WHOLE }).setState({ status: 'error', error: seed.wholeError, data: seed.whole, fetchStatus: 'idle' } as never)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Table)))
}

describe('the table of a drawer\'s pods says what its read did', () => {
  it('a page that failed on the server says why, with no count and no "none"', () => {
    const html = draw({ pageError: http(502) })
    expect(html).toContain('Could not read the list')
    expect(html).toContain('read said 502')
    expect(html).toContain('Pods (—)')
    expect(html).not.toContain('NONE')
  })

  it('a refusal, which is read the old way whole, says why when that read is refused too', () => {
    const html = draw({ pageError: http(403), wholeError: http(403) })
    expect(html).toContain('read said 403')
    expect(html).toContain('Pods (—)')
    expect(html).not.toContain('NONE')
  })

  it('a read on its way has no count and no "none"', () => {
    const html = draw({})
    expect(html).toContain('data-testid="section-loading"')
    expect(html).toContain('Pods (—)')
    expect(html).not.toContain('NONE')
  })

  it('rows held behind a failed page stay, with the failure line; an answered empty list says none', () => {
    const held = draw({ page: { items: [{ name: 'web-1' }], total: 1 }, whole: [{ name: 'web-1', namespace: 'ns' }], wholeError: http(502) })
    expect(held).toContain('ROWS 1')
    expect(held).toContain('read said 502')
    const empty = draw({ page: { items: [], total: 0 } })
    expect(empty).toContain('NONE')
    expect(empty).toContain('Pods (0)')
    expect(empty).not.toContain('Could not read')
  })
})

// the windows that draw a pod table of their own say so through the shared pieces, not a text of their own
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(n) && !/\.test\./.test(n) ? [p] : []
})

describe('every window that reads pods through a drawer hook uses the shared pieces', () => {
  const HOOK_FILES = new Set(['useNamespacePodTable.tsx', 'useServerPods.tsx', 'PodsReadNote.tsx'])
  // reads pods through useNamespacePodTable by another hook: workload-info/useOwnedWatchedResources.ts, drawn by WorkloadOwnedResources
  const DRAW = ['workload-info/WorkloadOwnedResources.tsx']
  it('draws podsCount and PodsReadNote', () => {
    const dir = __dirname
    const windows = walk(dir).map((f) => ({ at: f.slice(dir.length + 1), text: readFileSync(f, 'utf8') }))
      .filter((f) => !HOOK_FILES.has(f.at.split('/').pop()!) && (/\buse(NamespacePodTable|ServerPods)\(/.test(f.text) || DRAW.includes(f.at)))
    expect(windows.map((w) => w.at).sort()).toEqual(expect.arrayContaining([
      'ClusterRoleBindingInfo.tsx', 'ConfigMapInfo.tsx', 'PDBInfo.tsx', 'PriorityClassInfo.tsx', 'RoleBindingInfo.tsx', 'RuntimeClassInfo.tsx',
      'SecretInfo.tsx', 'ServiceAccountInfo.tsx', 'ServiceInfo.tsx', 'network-info/NetworkPolicyDetail.tsx', 'workload-info/WorkloadOwnedResources.tsx',
    ]))
    const lacking = windows.filter((w) => !(/\bpodsCount\(/.test(w.text) && /<PodsReadNote\b/.test(w.text))).map((w) => w.at)
    expect(lacking).toEqual([])
    // and none counts the pods by its own `.total` in a title
    expect(windows.filter((w) => /titleValues=\{\{ n: \w+Pods\.total \}\}/.test(w.text)).map((w) => w.at)).toEqual([])
  })
})
