import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ClusterMapError } from './ClusterMapError'

// The node map that was not read: what the page says, with a way to read it again (the map stops asking by itself).

const tr = (_key: string, fallback: string, opts?: Record<string, unknown>) => fallback.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(opts?.[k] ?? ''))
const err = (status: number, detail: string) => Object.assign(new Error(detail), { response: { status, data: { detail } } })

describe('the Cluster View map that was not read', () => {
  it('says a read that did not answer, with its reason and a Retry', () => {
    const html = renderToStaticMarkup(createElement(ClusterMapError, { error: err(502, 'the cluster did not answer'), onRetry: () => {}, tr }))
    expect(html).toContain('data-testid="cluster-view-error"')
    expect(html).toContain('the cluster did not answer')
    expect(html).toContain('data-testid="cluster-view-retry"')
  })
  it('says a refusal as one, also with a Retry', () => {
    const html = renderToStaticMarkup(createElement(ClusterMapError, { error: err(403, 'forbidden'), onRetry: () => {}, tr }))
    expect(html).toContain('data-testid="cluster-view-refused"')
    expect(html).toContain('data-testid="cluster-view-retry"')
  })
})
