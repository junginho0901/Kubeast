import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '../../i18n/locales/en.json'
import type { Member } from '@/services/api/types'
import type { ClusterMeta } from '@/services/api/clusters'
import ClusterAccessModal from './ClusterAccessModal'
import ClusterRoleMatrix from './ClusterRoleMatrix'
import ClusterAccessSection from '../account/ClusterAccessSection'

vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const render = (el: ReactElement, data: [QueryKey, unknown][]) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  for (const [key, value] of data) qc.setQueryData(key, value)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, el)))
}

// the box's input tag, whatever order its attributes came in
const box = (html: string, cluster = 'c1') => html.match(new RegExp(`<input[^>]*data-testid="cluster-addon-${cluster}-dashboard-write"[^>]*>`))?.[0] ?? ''
const off = (tag: string) => / disabled=""/.test(tag)
const on = (tag: string) => / checked=""/.test(tag)

interface Case { role?: string; grant?: Record<string, unknown>; perms?: string[]; sso?: boolean; admin?: boolean; self?: boolean }
const matrix = ({ role, grant, perms = ['resource.*.read'], sso, admin, self }: Case) =>
  render(createElement(ClusterRoleMatrix, { userID: 'u', canEdit: true, userIsGlobalAdmin: admin, isSelf: self }), [
    [['clusters-all', false], [{ id: 'c1', display_name: 'one' }]],
    [['roles'], [{ name: 'Read', permissions: perms }]],
    [['user-cluster-roles', 'u'], role ? { c1: role } : {}],
    [['user-cluster-grants', 'u'], grant ? [{ cluster_id: 'c1', role: 'Read', ...grant }] : []],
    [['oidc-config'], { addons_from_groups: !!sso }],
  ])

describe('the Dashboard write box in the user\'s Cluster access', () => {
  it('is off without a role, and says why', () => {
    const html = matrix({})
    expect(off(box(html))).toBe(true)
    expect(html).toContain('Give a role first.')
  })

  it('is offered on a grant of the whole cluster, unticked whatever "none" looks like', () => {
    for (const addons of [undefined, null, []]) {
      const tag = box(matrix({ role: 'Read', grant: { addons } }))
      expect([off(tag), on(tag)]).toEqual([false, false])
    }
  })

  it('is not offered on a grant limited to namespaces, and a stored one stays removable and says it has no effect', () => {
    const fresh = matrix({ role: 'Read', grant: { namespaces: ['a'] } })
    expect(off(box(fresh))).toBe(true)
    expect(fresh).toContain('Not given while the grant is limited to namespaces.')
    const stored = matrix({ role: 'Read', grant: { namespaces: ['a'], addons: ['dashboard-write'] } })
    expect([off(box(stored)), on(box(stored))]).toEqual([false, true])
    expect(stored).toContain('No effect while the grant is limited to namespaces.')
  })

  it('says when the role already has it or cannot read dashboards', () => {
    const perms = ['resource.*.*', 'ai.tool.*']
    const unticked = matrix({ role: 'Read', perms })
    expect(unticked).toContain('Tick this to keep it')
    expect(unticked).not.toContain('It stays if the role is lowered.')
    expect(matrix({ role: 'Read', perms, grant: { addons: ['dashboard-write'] } })).toContain('It stays if the role is lowered.')
    expect(matrix({ role: 'Read', perms: ['resource.pod.read'] })).toContain('The role cannot read dashboards')
  })

  it('is off on one\'s own account', () => {
    expect(off(box(matrix({ role: 'Read', grant: { addons: ['dashboard-write'] }, self: true })))).toBe(true)
  })

  it('names the cluster to a screen reader', () => {
    expect(box(matrix({ role: 'Read' }))).toContain('aria-label="Dashboard write, one"')
  })

  it('shows a stored one of a global admin, who has no rows', () => {
    expect(on(box(matrix({ admin: true, grant: { addons: ['dashboard-write'] } })))).toBe(true)
    expect(box(matrix({ admin: true, grant: {} }))).toBe('')
  })

  it('says single sign-on decides wherever the server says so, however the account was made', () => {
    const note = 'data-testid="cluster-addon-sso"'
    expect(matrix({ sso: true })).toContain(note)
    expect(matrix({ sso: false })).not.toContain(note)
  })
})

describe('where the role shows, the addon shows', () => {
  it('in the cluster\'s access window', () => {
    const html = render(createElement(ClusterAccessModal, { cluster: { id: 'c1', display_name: 'one' } as ClusterMeta, onClose: () => {} }), [
      [['cluster-user-roles', 'c1'], [{ user_id: 'u1', name: 'one', email: 'a@x', role: 'Read', addons: ['dashboard-write'], namespaces: ['a'] }, { user_id: 'u2', name: 'two', email: 'b@x', role: 'Read' }]],
      [['roles'], [{ name: 'Read' }]], [['admin-users', 'all'], []],
    ])
    expect(html).toContain('data-testid="cluster-access-addons-u1"')
    expect(html).toContain('Dashboard write')
    expect(html).toContain('no effect: limited to namespaces')
    expect(html).not.toContain('data-testid="cluster-access-addons-u2"')
  })

  it('in Settings → Cluster access', () => {
    const me = { id: 'me', cluster_roles: { c1: 'Read', c2: 'Read' }, cluster_addons: { c1: ['dashboard-write'] } } as unknown as Member
    const html = render(createElement(ClusterAccessSection, { me }), [
      [['access-requests', 'config'], { enabled: true, max_hours: 8, roles: ['Write'], help_text: '', help_url: '' }],
      [['clusters-accessible'], [{ id: 'c1', display_name: 'one' }, { id: 'c2', display_name: 'two' }]],
    ])
    expect(html).toContain('data-testid="account-cluster-addons-c1"')
    expect(html).not.toContain('data-testid="account-cluster-addons-c2"')
  })
})
