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
