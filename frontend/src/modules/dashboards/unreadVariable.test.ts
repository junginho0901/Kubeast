import { describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn() }))
vi.mock('./api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { panelRequests } from './queries'
import { resolveVariables, toScope, type VariableQueryRequest } from './variableState'
import type { Panel, Variable } from './model'

// A variable whose options could not be read and that holds no value, from the read that failed to the queries that
// name it: the panels' and the variables' own. (12-10: the namespace read answered 504 and every query asked namespace=~"()".)

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000
const ctx = { fromMs: FROM, toMs: TO, clusters: [], scopeCluster: 'kind-a', selectedCluster: 'kind-a', selections: {} }
const ns: Variable = { name: 'namespace', kind: 'query', store: 'prometheus', multi: true, query: { fn: 'label_values', label: 'namespace', expr: 'up' } } as Variable

const pod: Variable = { name: 'pod', kind: 'query', store: 'prometheus', multi: true, query: { fn: 'label_values', label: 'pod', expr: 'kube_pod_info{namespace=~"$namespace"}' } } as Variable
const container: Variable = { name: 'container', kind: 'query', store: 'prometheus', multi: true, query: { fn: 'label_values', label: 'container', expr: 'kube_pod_container_info{pod=~"$pod"}' } } as Variable

const read = async (variables: Variable[], failing: string[]) => {
  const asked: VariableQueryRequest[] = []
  const out = await resolveVariables(variables, ctx, async (req) => {
    asked.push(req)
    if (failing.includes(req.label ?? '')) throw new Error('504')
    return ['a', 'b']
  })
  return { out, asked }
}

describe('a variable whose read failed and that holds no value', () => {
  it('makes the panel queries naming it skipped, and one that names another goes out (read through toScope)', async () => {
    const { out } = await read([ns], ['namespace'])
    const panel = { kind: 'timeseries', title: 'p', queries: [{ refId: 'A', expr: 'up{namespace=~"$namespace"}' }, { refId: 'B', expr: 'up' }] } as Panel
    const requests = panelRequests(panel, { cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 720, utcOffsetSec: 0, scope: { variables: toScope(out, true), fromMs: FROM, toMs: TO } })
    expect(requests.map((r) => [r.kind, r.kind === 'skipped' ? r.reason : ''])).toEqual([['skipped', 'variableUnread'], ['prometheus', '']])
  })

  it('is no unread variable once it was read, even to an empty list', async () => {
    const out = await resolveVariables([ns], ctx, async () => [])
    expect(toScope(out, true)[0].unread).toBeUndefined()
  })

  it('does not send a chained variable\'s query that names it, and marks that variable unread too', async () => {
    const { out, asked } = await read([ns, pod, container], ['namespace'])
    expect(asked.map((a) => a.label)).toEqual(['namespace'])
    expect(out.map((v) => [v.name, v.value, v.error !== undefined])).toEqual([['namespace', [], true], ['pod', [], true], ['container', [], true]])
    expect(toScope(out, true).map((v) => v.unread)).toEqual([true, true, true])
    // the reason is the name of the variable with no value, which the screen words in its own language (no English text here)
    expect(out.map((v) => v.unreadParent)).toEqual([undefined, 'namespace', 'pod'])
    expect(JSON.stringify(out)).not.toContain('could not be read')
  })

  it('still reads a chained variable whose parent was read', async () => {
    const { asked } = await read([ns, pod], [])
    expect(asked.map((a) => a.label)).toEqual(['namespace', 'pod'])
    expect(asked[1].expr).toContain('namespace=~"a"')
  })
})
