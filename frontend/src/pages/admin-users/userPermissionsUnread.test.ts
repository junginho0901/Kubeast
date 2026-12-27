import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { UserDetailModal } from './UserDetailModal'

// The user window while the roles cannot be read: it does not say the user has no permissions.

vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: undefined }) }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: ({ children }: { children: unknown }) => children }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_: string, o?: { defaultValue?: string; reason?: string }) => (o?.defaultValue ?? _).replace('{{reason}}', o?.reason ?? '') }) }))

const matrix = vi.hoisted(() => ({ props: [] as { userIsGlobalAdmin?: boolean | null }[] }))
vi.mock('@/pages/admin/ClusterRoleMatrix', () => ({ default: (p: { userIsGlobalAdmin?: boolean | null }) => { matrix.props.push(p); return null } }))
vi.mock('./UserApiKeys', () => ({ default: () => null, UserApiKeys: () => null }))

const none = () => {}
const draw = (rolesError: unknown, rolesReading = false, canEditUsers = false) => renderToStaticMarkup(createElement(UserDetailModal, {
  detailUserId: 'u', rows: [{ id: 'u', name: 'u', email: 'u@example.com', role: { id: 1, name: 'ops' } } as never], roles: [], rolesError, rolesReading,
  detailEditing: false, detailDraft: { name: 'u', team: '', role_id: 1 }, setDetailDraft: none, setDetailEditing: none, detailError: null, setDetailError: none,
  teamOptions: [], canEditUsers, closeDetail: none, updateUserMutation: { isPending: false } as never, tr: (_, fallback) => fallback,
}))

describe('the user window and the roles', () => {
  it('says they could not be read, not "No permissions assigned."', () => {
    const html = draw({ response: { status: 500, data: { detail: 'store down' } } })
    expect(html).toContain('data-testid="user-permissions-failed"')
    expect(html).toContain('store down')
    expect(html).not.toContain('No permissions assigned.')
  })
  it('says they are being read, not that there are none', () => {
    const html = draw(null, true)
    expect(html).not.toContain('No permissions assigned.')
    expect(html).toContain('data-testid="user-permissions-reading"')
  })
  it('says there are none when they were read', () => {
    expect(draw(null)).toContain('No permissions assigned.')
  })
})

describe('the cluster access under the user window', () => {
  it('is not told the user is no global admin while the roles cannot be read', () => {
    draw({ response: { status: 500 } }, false, true)
    expect(matrix.props.at(-1)?.userIsGlobalAdmin).toBeNull()
  })
})
