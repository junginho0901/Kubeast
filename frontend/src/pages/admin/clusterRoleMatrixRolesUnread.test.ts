import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import ClusterRoleMatrix from './ClusterRoleMatrix'

// While the roles cannot be read nobody knows whether the user is a global admin: no grant rows are drawn.

const read = vi.hoisted(() => ({ rolesError: null as unknown }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === 'clusters-all' ? [{ id: 'c1', display_name: 'One' }] : undefined,
    error: queryKey[0] === 'roles' ? read.rolesError : null, isLoading: false,
  }),
  useQueryClient: () => ({}),
  useMutation: () => ({ isPending: false }),
}))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, permissions: {} }) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_: string, o?: { defaultValue?: string; reason?: string }) => (o?.defaultValue ?? _).replace('{{reason}}', o?.reason ?? '') }) }))

describe('cluster access with the roles unread', () => {
  it('says it is not known, with no row reading "No access"', () => {
    read.rolesError = { response: { status: 500, data: { detail: 'store down' } } }
    const html = renderToStaticMarkup(createElement(ClusterRoleMatrix, { userID: 'u', canEdit: true, userIsGlobalAdmin: null }))
    expect(html).toContain('data-testid="cluster-role-matrix-unknown"')
    expect(html).toContain('store down')
    expect(html).not.toContain('data-testid="cluster-role-matrix"')
    expect(html).not.toContain('data-testid="cluster-role-c1"')
  })
})
