import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import i18next from 'i18next'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

// The Teams screen marks the teams a sign-in group made (SSO), counts their people from the server and warns before
// one is deleted: its shares go and do not come back (docs/oidc.md, "Teams from groups").

const i18n = i18next.createInstance()
const ui = vi.hoisted(() => ({ lang: 'en', asked: [] as { message: string; danger?: boolean }[], deleted: [] as unknown[], confirmed: true }))
const rows = [
  { id: 1, type: 'team', name: 'ops', members: 0, created_at: '' },
  { id: 2, type: 'oidc_team', name: 'platform', external_id: 'g-platform', members: 7, created_at: '' },
]

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (o: { queryKey: unknown[] }) => ({ data: o.queryKey[0] === 'organizations' ? rows : [], error: null, errorUpdatedAt: 0, refetch: () => {} }),
  useMutation: (o: { mutationFn: unknown }) => ({
    mutate: (v: unknown) => { if (String(o.mutationFn).includes('adminDeleteOrganization')) ui.deleted.push(v) },
    reset: () => {},
    isPending: false,
    isError: false,
    variables: undefined,
    error: null,
  }),
  useQueryClient: () => ({ invalidateQueries: () => {} }),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => i18n.getFixedT(ui.lang)(key, options as never) }),
}))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/useAdaptiveTable', () => ({
  useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }),
}))
vi.mock('@/services/confirm', () => ({
  useConfirm: () => async (o: { message: string; danger?: boolean }) => {
    ui.asked.push(o)
    return ui.confirmed
  },
}))

import AdminOrganizations from './AdminOrganizations'

beforeAll(async () => {
  await i18n.init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
beforeEach(() => {
  ui.lang = 'en'
  ui.asked = []
  ui.deleted = []
  ui.confirmed = true
})
afterEach(() => fakeUnmount())

const byId = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id)

describe('Teams: SSO teams', () => {
  it('marks an SSO team and not a team made by hand, with its group in the hint', () => {
    const tree = fakeRender(() => AdminOrganizations())
    expect(byId(tree, 'team-sso-ops')).toHaveLength(0)
    const [badge] = byId(tree, 'team-sso-platform')
    expect(textsOf(badge).join('')).toBe('SSO')
    expect(badge.props.title).toBe('Made from the sign-in group g-platform')
  })

  it('counts an SSO team by the server count', () => {
    const tree = fakeRender(() => AdminOrganizations())
    const [row] = byId(tree, 'team-row-platform')
    expect(textsOf(row).join(' ')).toContain('7')
  })

  it('warns before deleting an SSO team and not before one made by hand', async () => {
    const tree = fakeRender(() => AdminOrganizations())
    await (byId(tree, 'team-delete-platform')[0].props.onClick as () => Promise<void>)()
    expect(ui.asked).toHaveLength(1)
    expect(ui.asked[0].message).toContain('do not come back')
    expect(ui.asked[0].message).toContain('"platform"')
    expect(ui.deleted).toEqual([{ id: 2, type: 'oidc_team' }])
    ui.asked = []
    await (byId(tree, 'team-delete-ops')[0].props.onClick as () => Promise<void>)()
    expect(ui.asked[0].message).toBe('Delete team "ops"?')
  })

  it('says it in Korean too', async () => {
    ui.lang = 'ko'
    ui.confirmed = false
    const tree = fakeRender(() => AdminOrganizations())
    expect(textsOf(byId(tree, 'team-sso-platform')[0]).join('')).toBe('SSO')
    await (byId(tree, 'team-delete-platform')[0].props.onClick as () => Promise<void>)()
    expect(ui.asked[0].message).toContain('옛 공유는 돌아오지 않습니다')
    expect(ui.deleted).toHaveLength(0)
  })
})
