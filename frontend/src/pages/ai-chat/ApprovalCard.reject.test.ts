import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const post = vi.fn(async () => ({ data: { id: 'a1', status: 'rejected' } }))
vi.mock('@/services/api/client', () => ({ client: { post: (...args: unknown[]) => post(...(args as [])), get: vi.fn(), put: vi.fn(), delete: vi.fn() } }))

import { aiApi } from '@/services/api/ai'
import { ApprovalCard } from './ApprovalCard'

beforeEach(() => {
  post.mockClear()
})

describe('rejecting a tool call', () => {
  it('sends no body without a reason, as before', async () => {
    await aiApi.rejectToolCall('a1')
    await aiApi.rejectToolCall('a1', '   ')
    expect(post.mock.calls).toEqual([['/ai/tool-approvals/a1/reject'], ['/ai/tool-approvals/a1/reject']])
  })

  it('sends the reason trimmed in the body', async () => {
    await aiApi.rejectToolCall('a1', '  wrong namespace ')
    expect(post.mock.calls).toEqual([['/ai/tool-approvals/a1/reject', { reason: 'wrong namespace' }]])
  })
})

describe('the approval card while it waits', () => {
  it('has a Reject button and no reason field until Reject is pressed', () => {
    const html = renderToStaticMarkup(createElement(ApprovalCard, { approvalId: 'a1', tool: 'k8s_scale', initialStatus: 'pending' }))
    expect(html).toContain('data-testid="approval-reject"')
    expect(html).not.toContain('approval-reject-reason')
  })
})

describe('a write that names no namespace', () => {
  const card = (tool: string, args: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(ApprovalCard, { approvalId: 'a1', tool, args, initialStatus: 'pending' }))
  const noted = 'data-testid="approval-no-namespace"'

  it('says so on the card', () => {
    expect(card('k8s_delete_resource', { resource_type: 'widgets', resource_name: 'w' })).toContain(noted)
    expect(card('k8s_apply_manifest', { yaml_content: 'apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: w\n' })).toContain(noted)
  })

  it('says nothing where one is named, or for a tool that writes no object', () => {
    expect(card('k8s_delete_resource', { resource_type: 'widgets', resource_name: 'w', namespace: 'shop' })).not.toContain(noted)
    expect(card('k8s_apply_manifest', { yaml_content: 'kind: ConfigMap\nmetadata:\n  name: c\n  namespace: shop\n' })).not.toContain(noted)
    expect(card('k8s_apply_manifest', { yaml_content: '{"kind":"ConfigMap","metadata":{"name":"c","namespace":"shop"}}' })).not.toContain(noted)
    expect(card('k8s_cordon_node', { node_name: 'n1' })).not.toContain(noted)
    // the Deployment is changed in shop, whatever its document's neighbours or comments are
    const web = 'kind: Deployment\nmetadata: # the web\n  name: web\n  namespace: shop\n'
    expect(card('k8s_apply_manifest', { yaml_content: `kind: Namespace\nmetadata:\n  name: shop\n---\n${web}` })).not.toContain(noted)
    expect(card('k8s_apply_manifest', { yaml_content: web.replaceAll('\n', '\r\n') })).not.toContain(noted)
  })
})
