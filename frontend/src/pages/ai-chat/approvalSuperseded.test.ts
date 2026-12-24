import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

const api = vi.hoisted(() => ({ getToolApproval: vi.fn(), approveToolCall: vi.fn(), rejectToolCall: vi.fn() }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/services/api/ai', () => ({ aiApi: api }))
vi.mock('@/components/DashboardPlanTable', () => ({ DashboardPlanTable: () => null }))

import { ApprovalCard } from './ApprovalCard'
import { announceApprovalsEnded } from '@/services/approvalEvents'
import { ActionButton } from '@/components/ui/ActionButton'

// A card a dashboards builder's newer card replaced: on screen it reads its approval again when the stream names it,
// and when a press is refused as no longer pending; it then shows it expired, with the reason ai-service wrote in the
// reader's words (aiChat.approval.result.superseded), and no buttons. A card nobody replaced is not read again.

const approval = (status: string, result: string | null = null, resultKey = '') => ({
  id: 'ap1', session_id: 's1', cluster: 'c1', tool: 'dashboards_create', args: { dashboard: {} }, status, result,
  result_key: resultKey, created_at: '', expires_at: '', decided_at: null,
})
const REPLACED = approval('expired', 'replaced by a newer plan', 'superseded')
const settle = () => new Promise((r) => setTimeout(r, 5))
const draw = () => fakeRender(() => ApprovalCard({ approvalId: 'ap1', tool: 'dashboards_create', args: { dashboard: {} }, cluster: 'c1', initialStatus: 'pending' }))
const status = () => elementsOf(draw(), (p) => p['data-testid'] === 'tool-approval-card')[0].props['data-approval-status']
const buttons = () => elementsOf(draw(), (_p, type) => type === ActionButton)

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  vi.stubGlobal('window', new EventTarget())
})
afterEach(() => {
  fakeUnmount()
  vi.unstubAllGlobals()
})

describe('a card a newer plan replaced', () => {
  it('reads its approval again when the stream names it, then shows why it can no longer be approved', async () => {
    api.getToolApproval.mockResolvedValueOnce(approval('pending')).mockResolvedValueOnce(REPLACED)
    draw()
    await settle()
    expect([status(), buttons().length]).toEqual(['pending', 2])
    announceApprovalsEnded(['ap2'])
    await settle()
    expect(api.getToolApproval).toHaveBeenCalledTimes(1)
    announceApprovalsEnded(['ap1'])
    await settle()
    expect(api.getToolApproval).toHaveBeenCalledTimes(2)
    expect([status(), buttons().length]).toEqual(['expired', 0])
    expect(textsOf(draw())).toContain('aiChat.approval.result.superseded')
  })

  it('reads its approval again when a press is refused as no longer pending', async () => {
    api.getToolApproval.mockResolvedValueOnce(approval('pending')).mockResolvedValueOnce(REPLACED)
    api.approveToolCall.mockRejectedValue(Object.assign(new Error('status 409'), { response: { status: 409, data: { detail: 'Approval is expired' } } }))
    draw()
    await settle()
    ;(buttons()[0].props.onClick as () => void)()
    await settle()
    expect(api.approveToolCall).toHaveBeenCalledWith('ap1')
    expect([status(), buttons().length]).toEqual(['expired', 0])
    expect(textsOf(draw())).toEqual(expect.arrayContaining(['aiChat.approval.result.superseded', 'Approval is expired']))
  })

  it('shows no reason for a card that expired by its time', async () => {
    api.getToolApproval.mockResolvedValueOnce(approval('expired'))
    draw()
    await settle()
    expect(status()).toBe('expired')
    expect(textsOf(draw())).not.toContain('aiChat.approval.result.superseded')
  })
})
