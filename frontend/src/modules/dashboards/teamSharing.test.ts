import { afterEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { name?: string }) => (o?.name ? `${o.name} (SSO)` : key) }) }))

import type { Dashboard, DashboardEnvelope, TeamRef } from './model'
import SettingsEditor from './edit/SettingsEditor'
import { loadDraft, saveDraft } from './edit/docHistory'
import { settingsForm, settingsProblems } from './edit/draft'
import { visibilityLabel } from './visibilityLabel'
import { saveDashboard } from './writes'

// Team sharing (W-33): the words for a team dashboard, the settings check that a team one names a team, the body a save
// sends (teams only with visibility team), and a draft that keeps its teams.

const doc: Dashboard = { apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { id: 'd1', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 }, spec: { time: { from: 'now-6h', to: 'now' }, panels: { a: { kind: 'text' } }, layout: { items: [{ panel: 'a', x: 0, y: 0, w: 24, h: 4 }] } } }
const infra: TeamRef = { id: 2, name: 'infra', source: 'manual' }
const data: TeamRef = { id: 1, name: 'data', source: 'manual' }
const sso: TeamRef = { id: 300, name: 'platform', source: 'oidc' }
const answer = { dashboard: doc, visibility: 'team', teams: [infra], owner_user_id: 'u1', created_at: '', updated_at: '' } as DashboardEnvelope
const t = ((key: string, o?: { teams?: string; name?: string }) => (key === 'dashboards.teamSharing.listTeam' ? `Team: ${o?.teams}` : key === 'dashboards.teamSharing.ssoName' ? `${o?.name} (SSO)` : key)) as never

describe('the words for a visibility', () => {
  it('names the teams of a team dashboard and keeps the two words of the others', () => {
    expect(visibilityLabel(t, 'team', [data, infra])).toBe('Team: data, infra')
    expect(visibilityLabel(t, 'team', [infra, sso])).toBe('Team: infra, platform (SSO)')
    expect(visibilityLabel(t, 'team')).toBe('Team: ')
    expect(visibilityLabel(t, 'shared')).toBe('dashboards.list.shared')
    expect(visibilityLabel(t, 'private')).toBe('dashboards.list.private')
  })
})

describe('the settings check', () => {
  it('asks a team dashboard for a team and asks the others for none', () => {
    const form = settingsForm(doc, 'team', [])
    expect(settingsProblems(form)).toContainEqual({ field: 'teams', code: 'required' })
    expect(settingsProblems({ ...form, teams: [infra] }).some((p) => p.field === 'teams')).toBe(false)
    expect(settingsProblems({ ...form, visibility: 'shared' }).some((p) => p.field === 'teams')).toBe(false)
  })

  it('keeps the teams when the choice moves away and the form is read again from a step', () => {
    expect(settingsForm(doc, 'shared', [infra]).teams).toEqual([infra])
    expect(settingsForm(doc, 'private').teams).toEqual([])
  })
})

describe('a save', () => {
  const api = () => ({ validate: vi.fn(async () => ({ valid: true, problems: [] })), create: vi.fn(async () => answer), update: vi.fn(async () => answer) })

  it('sends the teams with visibility team alone', async () => {
    const a = api()
    await saveDashboard(a, { id: 'd1', dashboard: doc, visibility: 'team', teams: [2] })
    expect(a.update).toHaveBeenCalledWith('d1', expect.objectContaining({ visibility: 'team', teams: [2] }))
    const b = api()
    await saveDashboard(b, { id: 'd1', dashboard: doc, visibility: 'shared', teams: [2] })
    expect((b.update.mock.calls as unknown[][])[0][1]).not.toHaveProperty('teams')
    const c = api()
    await saveDashboard(c, { dashboard: doc, visibility: 'team' })
    expect((c.create.mock.calls as unknown[][])[0][0]).not.toHaveProperty('teams')
  })
})

describe('the draft kept in the tab', () => {
  it('keeps a team draft with its teams, and still drops a draft made of another version', () => {
    const mem = new Map<string, string>()
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) }
    saveDraft(store, 'k', { v: 1, base: 3, doc, visibility: 'team', teams: [infra] })
    expect(loadDraft<Dashboard>(store, 'k', 3)?.teams).toEqual([infra])
    expect(loadDraft<Dashboard>(store, 'k', 4)).toBeNull()
    mem.set('k', JSON.stringify({ v: 1, base: 3, doc, visibility: 'team', teams: ['infra'] }))
    expect(loadDraft<Dashboard>(store, 'k', 3)?.teams).toBeUndefined()
    mem.set('k', JSON.stringify({ v: 1, base: 3, doc, visibility: 'everyone' }))
    expect(loadDraft<Dashboard>(store, 'k', 3)).toBeNull()
  })
})

describe('the team picker of the settings', () => {
  afterEach(() => fakeUnmount())
  type El = { type: unknown; props: Record<string, unknown> }
  // 200 teams of the sync, the person's own among them
  const many: TeamRef[] = Array.from({ length: 200 }, (_, i) => ({ id: 100 + i, name: `sso-${i}`, source: 'oidc' as const }))
  const render = (over: Record<string, unknown> = {}) => {
    const onChange = vi.fn()
    const onTeamSearch = vi.fn()
    const form = settingsForm(doc, 'team', [infra])
    const tree = fakeRender(() => SettingsEditor({ form, problems: [], onChange, isNew: false, ownsIt: true, clusters: [], teamChoices: many, teamMore: true, teamMine: [100], onTeamSearch, ...over }))
    // a team's box is the console's Toggle, which takes its test id as `testId`
    const find = (id: string) => (elementsOf(tree, (p) => p['data-testid'] === id || p['testId'] === id) as El[])[0]
    return { find, onChange, onTeamSearch, tree }
  }

  it('lists the picked teams first and the answer after them, with the person\'s own marked, and says there are more', () => {
    const { find } = render()
    const list = find('settings-team-list')
    const labels = elementsOf(list, (p) => /^settings-team-\d+$/.test(String(p['testId'] ?? ''))) as El[]
    expect(labels).toHaveLength(201)
    expect(JSON.stringify(labels[0])).toContain('infra')
    expect(JSON.stringify(labels[1])).toContain('sso-0 (SSO)')
    expect(JSON.stringify(labels[1])).toContain('dashboards.teamSharing.mine')
    expect(find('settings-team-more')).toBeDefined()
  })

  it('asks the service to search on Enter and on leaving the field, never on a keystroke', () => {
    const { find, onTeamSearch } = render()
    const input = find('settings-team-search')
    ;(input.props.onChange as (e: unknown) => void)({ target: { value: ' plat ' } })
    expect(onTeamSearch).not.toHaveBeenCalled()
    ;(input.props.onKeyDown as (e: unknown) => void)({ key: 'a', preventDefault: vi.fn() })
    expect(onTeamSearch).not.toHaveBeenCalled()
  })

  it('picks a team by its id and drops it by its id', () => {
    const { find, onChange } = render()
    ;(find('settings-team-100').props.onChange as () => void)()
    expect(onChange).toHaveBeenCalledWith({ teams: [infra, many[0]] })
    onChange.mockClear()
    ;(find('settings-team-2').props.onChange as () => void)()
    expect(onChange).toHaveBeenCalledWith({ teams: [] })
  })

  it('offers no search or more-line to a list that needs none', () => {
    const { find } = render({ teamMore: false, onTeamSearch: undefined, teamChoices: [infra, data] })
    expect(find('settings-team-search')).toBeUndefined()
    expect(find('settings-team-more')).toBeUndefined()
  })
})
