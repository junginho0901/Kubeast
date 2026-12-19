import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ClusterNodesNotRead } from './ClusterNodesNotRead'

// The node list that was not read: the map's NotReady marks and legend come from it, so their absence is said.

const tr = (_key: string, fallback: string, opts?: Record<string, unknown>) => fallback.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(opts?.[k] ?? ''))
const err = (status: number, detail: string) => Object.assign(new Error(detail), { response: { status, data: { detail } } })

describe('the Cluster View map without its node list', () => {
  it('says a read that did not answer, with its reason and a Retry', () => {
    const html = renderToStaticMarkup(createElement(ClusterNodesNotRead, { error: err(502, 'the cluster did not answer'), onRetry: () => {}, tr }))
    expect(html).toContain('data-testid="cluster-view-nodes-error"')
    expect(html).toContain('the cluster did not answer')
    expect(html).toContain('data-testid="cluster-view-nodes-retry"')
  })
  it('says a refusal in one quiet line, with no Retry', () => {
    const html = renderToStaticMarkup(createElement(ClusterNodesNotRead, { error: err(403, 'forbidden'), onRetry: () => {}, tr }))
    expect(html).toContain('data-testid="cluster-view-nodes-refused"')
    expect(html).not.toContain('role="alert"')
    expect(html).not.toContain('cluster-view-nodes-retry')
  })
})
