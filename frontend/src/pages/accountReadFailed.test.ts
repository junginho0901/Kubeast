import { createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18next from 'i18next'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { ReadFailed } from '@/components/ReadFailed'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

// A list of the account and admin screens that could not be read says so: never "none", never 0 people.

const i18n = i18next.createInstance()
// answers by the first part of the query key; a part in `failed` answers with an error and no data, `loading` with neither
const ui = vi.hoisted(() => ({ data: {} as Record<string, unknown>, failed: [] as string[], loading: [] as string[] }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (o: { queryKey: unknown[] }) => {
    const key = o.queryKey.slice(0, 2).join('/')
    const is = (list: string[]) => list.includes(key) || list.includes(String(o.queryKey[0])) || list.includes(o.queryKey.slice(0, 3).join('/'))
      || (o.queryKey.length === 2 && list.includes(`${key}!`))
    const error = is(ui.failed) ? { response: { status: 500, data: { detail: 'store down' } } } : null
    const data = error || is(ui.loading) ? undefined : ui.data[key] ?? ui.data[String(o.queryKey[0])]
    return { data, error, isError: !!error, isLoading: is(ui.loading), errorUpdatedAt: 0, refetch: () => {} }
  },
  useMutation: () => ({ mutate: () => {}, reset: () => {}, isPending: false, isError: false, variables: undefined, error: null }),
  useQueryClient: () => ({ invalidateQueries: () => {} }),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => i18n.getFixedT('en')(key, options as never) }),
}))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, permissions: { '*': ['*'] } }) }))
vi.mock('@/hooks/useAdaptiveTable', () => ({
  useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }),
}))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => false }))
vi.mock('@/hooks/useMCPConfig', () => ({ useMCPConfig: () => ({ state: 'off', query: {} }) }))

import AdminOrganizations from './AdminOrganizations'
import AdminRoles from './AdminRoles'
import ApiKeysSection from './account/ApiKeysSection'
import ClusterAccessSection from './account/ClusterAccessSection'

beforeAll(async () => {
  await i18n.init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
beforeEach(() => {
  ui.failed = []
  ui.loading = []
  ui.data = {
    'api-keys/config': { enabled: true, max_days: 90 }, 'api-keys/mine': [], 'clusters-accessible': [],
    'access-requests/config': { enabled: true, roles: ['Write'], max_hours: 8 }, 'access-requests/mine': [],
    roles: [{ id: 1, name: 'ops', description: '', is_system: false, permissions: [] }], permissions: [], 'admin-users': [],
    organizations: [{ id: 1, type: 'team', name: 'ops', members: 4, created_at: '' }],
  }
})
afterEach(() => fakeUnmount())

const byId = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id || p.testId === id)
const words = (tree: unknown) => [...textsOf(tree), ...elementsOf(tree, (p) => typeof p.title === 'string').map((e) => e.props.title as string)].join(' | ')
const press = (tree: unknown, match: (p: Record<string, unknown>) => boolean) => (elementsOf(tree, match)[0].props.onClick as () => void)()

describe('the words of a read that failed', () => {
  it('give the reason and a retry', () => {
    const html = renderToStaticMarkup(createElement(ReadFailed, { error: { response: { status: 500, data: { detail: 'store down' } } }, onRetry: () => {}, 'data-testid': 'x' }))
    expect(html).toContain('Could not read the list: ')
    expect(html).toContain('store down')
    expect(html).toContain('Retry')
    expect(html).toContain('role="alert"')
  })
})

describe('API keys', () => {
  const draw = () => fakeRender(() => ApiKeysSection())
  it('says the keys could not be read, not "No keys yet."', () => {
    ui.failed = ['api-keys/mine']
    const tree = draw()
    expect(byId(tree, 'api-keys-failed')).toHaveLength(1)
    expect(words(tree)).not.toContain('No keys yet.')
  })
  it('says neither while the keys are read, and "No keys yet." for an empty answer', () => {
    ui.loading = ['api-keys/mine']
    expect(words(draw())).not.toContain('No keys yet.')
    ui.loading = []
    fakeUnmount()
    expect(words(draw())).toContain('No keys yet.')
  })
})

describe('the clusters of a new API key', () => {
  const open = () => press(fakeRender(() => ApiKeysSection()), (p) => p['data-testid'] === 'api-key-create-open')
  it('are said to be unread, and that the key would reach every cluster', () => {
    ui.failed = ['clusters-accessible']
    open()
    const tree = fakeRender(() => ApiKeysSection())
    expect(byId(tree, 'api-key-clusters-failed')).toHaveLength(1)
    expect(textsOf(byId(tree, 'api-key-clusters-all')).join('')).toContain('every cluster you can reach')
  })
  it('are not said to be unread for an empty answer', () => {
    open()
    const tree = fakeRender(() => ApiKeysSection())
    expect(byId(tree, 'api-key-clusters-failed')).toHaveLength(0)
    expect(byId(tree, 'api-key-clusters-all')).toHaveLength(0)
  })
})

describe('Cluster access', () => {
  const draw = () => fakeRender(() => ClusterAccessSection({ me: undefined }))
  const NONE = 'You have no cluster access yet.'
  it('says the settings could not be read, not a list, when the config read fails', () => {
    ui.failed = ['access-requests/config']
    const said = words(byId(draw(), 'cluster-access-config-failed'))
    expect(said).toContain('Could not read the Cluster access settings: ')
    expect(said).not.toContain('the list')
    expect(i18n.getFixedT('ko')('accessRequests.mine.configReadFailed', { reason: 'x' })).toBe('Cluster access 설정을 읽지 못했습니다: x')
  })
  it('says the clusters could not be read, not that there is no access', () => {
    ui.failed = ['clusters-accessible']
    const tree = draw()
    expect(byId(tree, 'cluster-access-failed')).toHaveLength(1)
    expect(words(tree)).not.toContain(NONE)
  })
  it('keeps "My requests" and says they could not be read', () => {
    ui.failed = ['access-requests/mine', 'access-requests/admin']
    const tree = draw()
    expect(byId(tree, 'my-access-requests-failed')).toHaveLength(1)
    expect(words(tree)).toContain('My requests')
  })
  it('says there is no access for an empty answer, with no failure', () => {
    const tree = draw()
    expect(words(tree)).toContain(NONE)
    expect(byId(tree, 'my-access-requests-failed')).toHaveLength(0)
  })
})

describe('Roles', () => {
  const draw = () => fakeRender(() => AdminRoles())
  const open = () => press(draw(), (p) => p.title === 'View users with this role')
  it('gives no count of 0 and says the members could not be read', () => {
    ui.failed = ['admin-users']
    expect(byId(draw(), 'role-counts-failed')).toHaveLength(1)
    expect(textsOf(byId(draw(), 'role-row-ops')).join(' ')).not.toMatch(/\b0\b/)
    open()
    expect(byId(draw(), 'role-members-failed')).toHaveLength(1)
    expect(words(draw())).not.toContain('No users assigned to this role.')
  })
  it('offers to read the members again under the table', () => {
    ui.failed = ['admin-users']
    expect(byId(draw(), 'role-counts-retry')).toHaveLength(1)
  })
  it('says there are none for an empty answer', () => {
    open()
    expect(words(draw())).toContain('No users assigned to this role.')
    expect(byId(draw(), 'role-counts-failed')).toHaveLength(0)
  })
  it('says the permissions could not be read in the role window', () => {
    ui.failed = ['permissions']
    press(draw(), (p) => textsOf(p.children).join('') === 'Create Role')
    expect(byId(draw(), 'role-permissions-failed')).toHaveLength(1)
  })
})

describe('Teams made by hand', () => {
  const draw = () => fakeRender(() => AdminOrganizations())
  const open = () => press(draw(), (p) => p.title === 'View members')
  it('keep the server count and do not say the team is empty', () => {
    ui.failed = ['admin-users']
    expect(textsOf(byId(draw(), 'team-row-ops')).join(' ')).toContain('4')
    open()
    expect(byId(draw(), 'org-members-failed')).toHaveLength(1)
    expect(words(draw())).not.toContain('No members in this organization.')
  })
  it('are empty for an empty answer', () => {
    open()
    expect(words(draw())).toContain('No members in this organization.')
  })
})

// the number a window's heading gives, in brackets after its words
const headingCount = (tree: unknown) => textsOf(elementsOf(tree, (p) => p.subtitle !== undefined)[0]?.props.subtitle).join('').match(/\(\d+\)/)

describe('the member windows give no number they did not read', () => {
  const roles = () => fakeRender(() => AdminRoles())
  const teams = () => fakeRender(() => AdminOrganizations())
  it('of a role, unread or still being read', () => {
    for (const set of ['failed', 'loading'] as const) {
      ui[set] = ['admin-users']
      press(roles(), (p) => p.title === 'View users with this role')
      expect(headingCount(roles()), set).toBeNull()
      expect(words(roles()), set).not.toContain('No users assigned to this role.')
      ui[set] = []
      fakeUnmount()
    }
    press(roles(), (p) => p.title === 'View users with this role')
    expect(headingCount(roles())?.[0]).toBe('(0)')
  })
  it('of a team made by hand', () => {
    ui.failed = ['admin-users']
    press(teams(), (p) => p.title === 'View members')
    expect(headingCount(teams())).toBeNull()
  })
})

describe('"My requests" with one of its two reads failed', () => {
  it('says so for either one', () => {
    // the page of requests alone, then the newest requests alone ('!')
    for (const read of ['access-requests/mine/page', 'access-requests/mine!']) {
      ui.failed = [read]
      expect(byId(fakeRender(() => ClusterAccessSection({ me: undefined })), 'my-access-requests-failed'), read).toHaveLength(1)
      fakeUnmount()
    }
  })
})
