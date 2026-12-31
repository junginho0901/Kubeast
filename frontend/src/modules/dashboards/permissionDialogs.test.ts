import { afterEach, describe, expect, it, vi } from 'vitest'

// The two permission windows: what is not read is never shown as nobody, a widening change is asked first, another's
// change is not written over, and a refusal is shown in the service's words.

const seen = vi.hoisted(() => ({
  access: null as null | Record<string, unknown>,
  list: null as null | Record<string, unknown>,
  folders: [] as unknown[],
  // the status a read of a folder's list answers once set
  listStatus: 0,
  fail: null as null | { status: number; detail: string },
  writes: [] as string[],
  asked: [] as string[],
  answer: true,
  was: [] as (string | undefined)[],
  changed: false,
  searches: 0,
  me: 'viewer',
  // what reading who has it answers once set: a failing status, or an answer held back
  accessStatus: 0,
  held: null as null | Promise<void>,
}))
const failed = () => Object.assign(new Error('x'), { response: { status: seen.fail!.status, data: { detail: seen.fail!.detail } } })
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('./strings', () => ({}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ id: seen.me }) } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (p: { children?: unknown; footerStart?: unknown; footer?: unknown }) => [p.children ?? null, p.footerStart ?? null, p.footer ?? null] }))
vi.mock('@/components/ui/Select', async () => {
  const { createElement: h } = await import('react')
  return { default: (p: { testId?: string; value: string; onChange: (v: string) => void }) => h('select', { 'data-testid': p.testId, value: p.value, onChange: (e: { target: { value: string } }) => p.onChange(e.target.value) }) }
})
vi.mock('@/services/api/client', () => ({
  client: {
    get: async (url: string) => {
      if (url === '/dashboards/folders') return { data: { folders: seen.folders } }
      if (seen.listStatus && url.startsWith('/dashboards/folders/')) throw Object.assign(new Error('x'), { response: { status: seen.listStatus, data: { detail: 'not yours' } } })
      if (url === '/dashboards/people') seen.searches++
      if (url.endsWith('/access')) {
        if (seen.held) await seen.held
        if (seen.accessStatus) throw Object.assign(new Error('x'), { response: { status: seen.accessStatus, data: { detail: 'not yours' } } })
      }
      if (seen.fail) throw failed()
      if (url === '/dashboards/people') return { data: { people: [{ id: 'u3', name: 'Kim', email: 'kim@example.test' }] } }
      return { data: structuredClone(url.endsWith('/access') ? seen.access : seen.list) }
    },
    put: async (url: string, body: { level: string; was?: string }) => {
      seen.writes.push(`PUT ${url} ${body.level}`)
      seen.was.push(body.was)
      if (seen.changed) throw Object.assign(new Error('x'), { response: { status: 409, data: { detail: 'changed', code: 'line_changed' } } })
      if (seen.fail) throw failed()
      if (url.endsWith('/owner')) return { data: { owner: { id: 'u3', name: 'Kim', email: '' }, name: 'ops' } }
    },
    delete: async (url: string) => { seen.writes.push(`DELETE ${url}`) },
    post: async (url: string, body: { path: string }) => { seen.writes.push(`POST ${url} ${body.path}`); return { data: structuredClone(seen.list) } },
  },
}))

import { createElement, type ReactElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { ConfirmContext } from '@/services/confirm'
import { mount, type Mounted } from './renderTest'
import PermissionsDialog from './PermissionsDialog'
import FolderPermissionsDialog from './FolderPermissionsDialog'
import TransferDialog from './TransferDialog'
import en from './locales/en.json'
import ko from './locales/ko.json'

let mounted: Mounted | null = null
let queries = new QueryClient()
afterEach(async () => {
  seen.listStatus = 0
  await mounted?.unmount()
  mounted = null
  Object.assign(seen, { access: null, list: null, folders: [], fail: null, writes: [], asked: [], answer: true, was: [], changed: false, searches: 0, me: 'viewer', accessStatus: 0, held: null })
})

async function open(el: ReactElement) {
  queries = new QueryClient()
  const confirm = async (o: { message?: string }) => { seen.asked.push(o.message ?? ''); return seen.answer }
  mounted = await mount(createElement(QueryClientProvider, { client: queries }, createElement(ConfirmContext.Provider, { value: confirm }, el)))
  await mounted.settle()
  await mounted.settle()
  return mounted
}
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }
const choose = async (m: Mounted, id: string, value: string) => { await m.change(m.find(id), value); await m.settle() }

const access = (grants: unknown[] = []) => ({ owner: { id: 'u1', name: 'Own', email: '' }, visibility: 'private', edit_access: 'inherit', grants })
const grant = (level: string) => ({ kind: 'user', principal: 'u2', name: 'Lee', level, origin: 'share' })
const dashboard = () => createElement(PermissionsDialog, { id: 'd1', title: 'Ops', cluster: 'c1', onClose: () => undefined })
const addKim = async (m: Mounted) => {
  await m.change(m.find('principal-search'), 'kim')
  await press(m, 'principal-search-go')
  await press(m, 'principal-found-u3')
  await press(m, 'principal-add')
}

describe('who has a dashboard', () => {
  it('says it could not read, and never nobody', async () => {
    seen.fail = { status: 500, detail: 'no database' }
    const m = await open(dashboard())
    expect(m.find('permissions-unread')?.textContent).toContain('no database')
    expect(m.find('permissions-nobody')).toBeNull()
    expect(m.find('principal-picker')).toBeNull()
  })

  it('names who is added before it is sent, and sends nothing on a no', async () => {
    seen.access = access()
    seen.answer = false
    const m = await open(dashboard())
    await addKim(m)
    expect(seen.asked[0]).toContain('Kim')
    expect(seen.writes).toEqual([])
    seen.answer = true
    await press(m, 'principal-add')
    expect(seen.writes).toEqual(['PUT /dashboards/d1/grants/user/u3 view'])
  })

  it('sends the level it showed, and says another changed it where the service says so', async () => {
    seen.access = access([grant('view')])
    const m = await open(dashboard())
    seen.changed = true
    await choose(m, 'permissions-level-u2', 'edit')
    expect(seen.was).toEqual(['view'])
    expect(m.find('permissions-stale')).not.toBeNull()
    expect(m.find('permissions-write-failed')).toBeNull()
  })

  it('sends an empty was for a person it showed nothing for', async () => {
    seen.access = access()
    const m = await open(dashboard())
    await addKim(m)
    expect(seen.was).toEqual([''])
  })

  it('clears the pick once it is written, and keeps it on a no', async () => {
    seen.access = access()
    seen.answer = false
    const m = await open(dashboard())
    await addKim(m)
    expect(m.props(m.find('principal-add')).disabled).toBe(false)
    seen.answer = true
    await press(m, 'principal-add')
    expect(m.props(m.find('principal-add')).disabled).toBe(true)
  })

  it('draws a former owner\'s two rows as one line at the higher level, and one press removes it', async () => {
    seen.access = access([grant('view'), { ...grant('edit'), origin: 'transfer' }])
    const m = await open(dashboard())
    expect(m.findAll((n) => n.attributes?.['data-testid'] === 'permissions-remove-u2')).toHaveLength(1)
    expect(m.find('permissions-given')?.textContent).toContain('dashboards.permissions.levels.edit')
    expect(m.find('permissions-given')?.textContent).toContain('dashboards.permissions.formerOwner')
    // the level of the given row alone would change nothing they may do
    expect(m.find('permissions-level-u2')).toBeNull()
    await m.click(m.find('permissions-remove-u2'))
    await m.settle()
    expect(seen.writes).toEqual(['DELETE /dashboards/d1/grants/user/u2'])
    expect(m.find('permissions-stale')).toBeNull()
  })

  it('searches the same words again after a failed search', async () => {
    seen.access = access()
    const m = await open(dashboard())
    seen.fail = { status: 500, detail: 'no database' }
    await m.change(m.find('principal-search'), 'kim')
    await press(m, 'principal-search-go')
    expect(m.find('principal-search-failed')).not.toBeNull()
    seen.fail = null
    await press(m, 'principal-search-go')
    expect(seen.searches).toBe(2)
    expect(m.find('principal-found-u3')).not.toBeNull()
  })

  it('reads no panel again after a change of who has it', async () => {
    seen.access = access([grant('view')])
    const m = await open(dashboard())
    queries.setQueryData(['dashboards', 'query', 'p1'], 1)
    queries.setQueryData(['dashboards', 'list'], 1)
    await choose(m, 'permissions-level-u2', 'edit')
    expect(queries.getQueryState(['dashboards', 'query', 'p1'])?.isInvalidated).toBe(false)
    expect(queries.getQueryState(['dashboards', 'list'])?.isInvalidated).toBe(true)
  })

  it('shows the service\'s own reason for a refusal', async () => {
    seen.access = access()
    const m = await open(dashboard())
    await m.change(m.find('principal-search'), 'kim')
    await press(m, 'principal-search-go')
    await press(m, 'principal-found-u3')
    seen.fail = null
    const { client } = await import('@/services/api/client')
    const put = vi.spyOn(client, 'put').mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 409, data: { detail: 'uses private variables' } } }))
    await press(m, 'principal-add')
    expect(m.find('permissions-write-failed')?.textContent).toContain('uses private variables')
    put.mockRestore()
  })

  it('shows nothing of an earlier read once the service refuses who has it', async () => {
    seen.access = access([grant('view')])
    let closed = 0
    const m = await open(createElement(PermissionsDialog, { id: 'd1', title: 'Ops', cluster: 'c1', onClose: () => { closed++ } }))
    expect(m.find('permissions-owner')).not.toBeNull()
    // another gave it away meanwhile: the read after a write is refused
    seen.accessStatus = 403
    await press(m, 'permissions-remove-u2')
    await m.settle()
    expect(m.find('permissions-unread')).not.toBeNull()
    expect(m.find('permissions-owner')).toBeNull()
    expect(m.find('permissions-transfer')).toBeNull()
    expect(m.find('principal-add')).toBeNull()
    expect(closed).toBe(0)
  })

  it('closes once the results of its own transfer are closed and nothing is left to see', async () => {
    seen.access = access()
    let closed = 0
    const m = await open(createElement(PermissionsDialog, { id: 'd1', title: 'Ops', cluster: 'c1', onClose: () => { closed++ } }))
    await press(m, 'permissions-transfer')
    await m.change(m.find('person-search'), 'kim')
    await press(m, 'person-search-go')
    await press(m, 'person-found-u3')
    seen.accessStatus = 403
    await press(m, 'transfer-confirm')
    await m.settle()
    // the results stay while their window is open
    expect(m.find('transfer-result-d1')).not.toBeNull()
    expect(closed).toBe(0)
    await press(m, 'transfer-close')
    await m.settle()
    await m.settle()
    expect(closed).toBeGreaterThan(0)
    expect(m.find('permissions-owner')).toBeNull()
    expect(m.find('permissions-transfer')).toBeNull()
  })

  // the transfer window up to its confirm button, over a window that counts its closing
  const toConfirm = async () => {
    seen.access = access([grant('view')])
    const closed = { count: 0 }
    const m = await open(createElement(PermissionsDialog, { id: 'd1', title: 'Ops', cluster: 'c1', onClose: () => { closed.count++ } }))
    await press(m, 'permissions-transfer')
    await m.change(m.find('person-search'), 'kim')
    await press(m, 'person-search-go')
    await press(m, 'person-found-u3')
    return { m, closed }
  }
  const transferAndClose = async (m: Mounted) => {
    await press(m, 'transfer-confirm')
    await press(m, 'transfer-close')
    await m.settle()
  }

  it('shows no old owner while the read after its own transfer is on its way', async () => {
    const { m, closed } = await toConfirm()
    let answer: () => void = () => undefined
    seen.held = new Promise<void>((resolve) => { answer = resolve })
    await transferAndClose(m)
    expect(m.find('permissions-owner')).toBeNull()
    expect(m.find('permissions-transfer')).toBeNull()
    expect(m.text()).toContain('dashboards.permissions.loading')
    seen.held = null
    answer()
    await m.settle()
    expect(m.find('permissions-owner')).not.toBeNull()
    // that read answered: losing the right later closes nothing
    seen.accessStatus = 403
    await press(m, 'permissions-remove-u2')
    await m.settle()
    expect(m.find('permissions-unread')).not.toBeNull()
    expect(closed.count).toBe(0)
  })

  it.each([500, 404])('shows no old owner when the read after its own transfer answers %i', async (status) => {
    const { m, closed } = await toConfirm()
    seen.accessStatus = status
    await transferAndClose(m)
    expect(m.find('permissions-owner')).toBeNull()
    expect(m.find('permissions-transfer')).toBeNull()
    expect(closed.count > 0).toBe(status === 404)
  })

  it('stays open over a refusal after a transfer that was not taken', async () => {
    const { m, closed } = await toConfirm()
    seen.fail = { status: 409, detail: 'name taken' }
    await press(m, 'transfer-confirm')
    expect(m.find('transfer-result-d1')?.textContent).toContain('name taken')
    seen.fail = null
    seen.accessStatus = 403
    await press(m, 'transfer-close')
    await m.settle()
    expect(m.find('permissions-unread')).not.toBeNull()
    expect(closed.count).toBe(0)
  })

  // the manage tab and a window opened again read the same key
  it('drops what was read of who has each one it gave or may have given, wherever it was given from', async () => {
    const send = async (id: string) => {
      if (id === 'd2') throw Object.assign(new Error('x'), { response: { status: 409, data: { detail: 'locked' } } })
      if (id === 'd3') throw new Error('Network Error')
      return { owner: { id: 'u3', name: 'Kim', email: '' }, name: 'Ops' }
    }
    const m = await open(createElement(TransferDialog, { targets: [{ id: 'd1', title: 'Ops' }, { id: 'd2', title: 'Web' }, { id: 'd3', title: 'Db' }], keeps: '', send, onClose: () => undefined }))
    queries.setQueryData(['dashboards', 'access', 'd1'], access())
    queries.setQueryData(['dashboards', 'access', 'd2'], access())
    queries.setQueryData(['dashboards', 'access', 'd3'], access())
    await m.change(m.find('person-search'), 'kim')
    await press(m, 'person-search-go')
    await press(m, 'person-found-u3')
    await press(m, 'transfer-confirm')
    expect(queries.getQueryData(['dashboards', 'access', 'd1'])).toBeUndefined()
    expect(queries.getQueryData(['dashboards', 'access', 'd2'])).toBeDefined()
    expect(queries.getQueryData(['dashboards', 'access', 'd3'])).toBeUndefined()
    expect(m.find('transfer-result-d2')?.textContent).toContain('dashboards.transfer.failed')
    expect(m.find('transfer-result-d3')?.textContent).toContain('dashboards.transfer.unknown')
  })

  it.each([502, undefined])('says it does not know after an answer of %s, shows no old owner and stays open', async (status) => {
    const { m, closed } = await toConfirm()
    const { client } = await import('@/services/api/client')
    const put = vi.spyOn(client, 'put').mockRejectedValueOnce(status ? Object.assign(new Error('x'), { response: { status, data: { detail: 'bad gateway' } } }) : new Error('Network Error'))
    seen.accessStatus = 500
    await press(m, 'transfer-confirm')
    expect(m.find('transfer-result-d1')?.textContent).toContain('dashboards.transfer.unknown')
    expect(m.find('transfer-result-d1')?.textContent).not.toContain('dashboards.transfer.failed')
    expect(m.find('permissions-owner')).toBeNull()
    seen.accessStatus = 403
    await press(m, 'transfer-close')
    await m.settle()
    expect(m.find('permissions-unread')).not.toBeNull()
    expect(closed.count).toBe(0)
    put.mockRestore()
  })

  it('keeps what it read when a read fails and nothing was given away', async () => {
    seen.access = access([grant('view')])
    const m = await open(dashboard())
    seen.accessStatus = 500
    await press(m, 'permissions-remove-u2')
    await m.settle()
    expect(m.find('permissions-unread')).not.toBeNull()
    expect(m.find('permissions-owner')).not.toBeNull()
    expect(m.find('permissions-transfer')).not.toBeNull()
  })

  it('leaves the owner\'s own old access out for them alone', async () => {
    const own = { kind: 'user', principal: 'u1', name: 'Own', level: 'edit', origin: 'admin', expires_at: '2026-01-02T00:00:00Z', created_at: '2026-01-01T00:00:00Z' }
    seen.access = access([own])
    seen.me = 'u1'
    let m = await open(dashboard())
    expect(m.find('permissions-admin')).toBeNull()
    await m.unmount()
    seen.me = 'another-administrator'
    m = await open(dashboard())
    expect(m.find('permissions-admin')?.textContent).toContain('Own')
  })

  it('says who still sees a dashboard others do not', async () => {
    seen.access = access()
    const m = await open(createElement(PermissionsDialog, { id: 'd1', title: 'Ops', cluster: 'c1', hidden: true, onClose: () => undefined }))
    expect(m.find('permissions-hidden')?.textContent).toBe('dashboards.folders.hidden')
    expect(en.dashboards.folders.hidden).toContain('those given it directly and administrators')
  })

  it('shows the administrators\' accesses, ended ones too, and no transfer of a dashboard kept from files', async () => {
    seen.access = access([{ kind: 'user', principal: 'a1', name: 'Root', level: 'edit', origin: 'admin', expires_at: '2026-01-02T00:00:00Z', created_at: '2026-01-01T00:00:00Z' }])
    let m = await open(dashboard())
    expect(m.find('permissions-admin')?.textContent).toContain('Root')
    expect(m.find('permissions-transfer')).not.toBeNull()
    await m.unmount()
    m = await open(createElement(PermissionsDialog, { id: 'd1', title: 'Ops', cluster: 'c1', provisioned: true, onClose: () => undefined }))
    expect(m.find('permissions-transfer')).toBeNull()
  })

  it('offers no transfer to one the service will not tell who has it', async () => {
    seen.fail = { status: 403, detail: 'not yours' }
    const m = await open(dashboard())
    expect(m.find('permissions-transfer')).toBeNull()
  })

  it('takes no giving for a dashboard of every cluster', async () => {
    seen.access = access()
    const m = await open(createElement(PermissionsDialog, { id: 'd1', title: 'Ops', cluster: '*', onClose: () => undefined }))
    expect(m.find('permissions-no-giving')).not.toBeNull()
    expect(m.find('principal-picker')).toBeNull()
  })
})

const summary = (path: string) => ({ id: 'f1', path, level: 'none', can_change: true })
const folderList = (lines: unknown[]) => ({ id: 'f1', path: 'team', lines, dashboards: 3 })
const everyone = (level: string) => ({ kind: 'everyone', principal: 'all', level })
const folderWindow = (admin: boolean) => createElement(FolderPermissionsDialog, { path: 'team', admin, onClose: () => undefined })

describe('a folder\'s list', () => {
  it('is made by an administrator alone', async () => {
    let m = await open(folderWindow(false))
    expect(m.find('folder-no-list')).not.toBeNull()
    expect(m.find('folder-make')).toBeNull()
    await m.unmount()
    m = await open(folderWindow(true))
    await press(m, 'folder-make')
    expect(seen.writes).toEqual(['POST /dashboards/folders team'])
    expect(seen.asked).toEqual([])
  })

  it('is not said to be missing to one who may no longer see it', async () => {
    const m = await open(folderWindow(false))
    expect(m.find('folder-no-list')?.textContent).toContain('dashboards.folders.unseen')
    expect(m.find('folder-no-list')?.textContent).not.toContain('dashboards.folders.noList')
  })

  it('no longer says nothing changed once a line is changed after it was made', async () => {
    const m = await open(folderWindow(true))
    seen.folders = [summary('team')]
    seen.list = folderList([everyone('view')])
    await press(m, 'folder-make')
    await m.settle()
    expect(m.text()).toContain('dashboards.folders.made')
    await press(m, 'folder-remove-all')
    expect(m.text()).not.toContain('dashboards.folders.made')
  })

  it('is removed by an administrator alone, and only as it was shown', async () => {
    seen.folders = [summary('team')]
    seen.list = folderList([everyone('view')])
    let m = await open(folderWindow(false))
    expect(m.find('folder-delete')).toBeNull()
    await m.unmount()
    m = await open(folderWindow(true))
    seen.list = folderList([everyone('edit')])
    await press(m, 'folder-delete')
    expect(seen.asked[0]).toBe('dashboards.folders.removeToEveryone')
    expect(seen.writes).toEqual([])
    expect(m.find('folder-stale')).not.toBeNull()
  })

  it('asks before a line is widened and not before it is narrowed or removed', async () => {
    seen.folders = [summary('team')]
    seen.list = folderList([everyone('view'), { kind: 'team', principal: '7', name: 'web', level: 'manage' }])
    const m = await open(folderWindow(false))
    await choose(m, 'folder-level-7', 'view')
    await press(m, 'folder-remove-all')
    expect(seen.asked).toEqual([])
    await choose(m, 'folder-level-all', 'edit')
    expect(seen.asked).toHaveLength(1)
    expect(seen.writes).toEqual(['PUT /dashboards/folders/f1/grants/team/7 view', 'DELETE /dashboards/folders/f1/grants/everyone/all', 'PUT /dashboards/folders/f1/grants/everyone/all edit'])
  })

  it('sends each line\'s shown level, so that a line taken away meanwhile is not made again', async () => {
    seen.folders = [summary('team')]
    seen.list = folderList([everyone('edit')])
    const m = await open(folderWindow(false))
    seen.changed = true
    await choose(m, 'folder-level-all', 'view')
    expect(seen.was).toEqual(['edit'])
    expect(m.find('folder-stale')).not.toBeNull()
  })

  it('asks of manage that it changes the list, and of everyone by the sentence adding uses', async () => {
    seen.folders = [summary('team')]
    seen.list = folderList([everyone('view'), { kind: 'team', principal: '7', name: 'web', level: 'edit' }])
    const m = await open(folderWindow(false))
    seen.answer = false
    await choose(m, 'folder-level-7', 'manage')
    await choose(m, 'folder-level-all', 'edit')
    expect(seen.asked[0]).toContain('dashboards.folders.widenManage')
    expect(seen.asked[1]).toContain('dashboards.folders.widenEveryone')
  })

  it('names a deleted person and team as such, not by their id', async () => {
    seen.folders = [summary('team')]
    seen.list = folderList([{ kind: 'user', principal: 'gone-u', level: 'view' }, { kind: 'team', principal: '99', level: 'view' }])
    const m = await open(folderWindow(false))
    expect(m.text()).toContain('dashboards.permissions.deletedUser')
    expect(m.text()).toContain('dashboards.permissions.deletedTeam')
    expect(m.text()).not.toContain('gone-u')
  })

  it('words the screens as they are', () => {
    expect(en.dashboards.permissions.adminMayOpen).toContain('shown over the title')
    expect(ko.dashboards.permissions.adminMayOpen).toContain('제목 위')
    expect(ko.dashboards.folders.narrows + ko.dashboards.folders.decides).not.toContain('Shared')
  })

  it('says it could not read the list, with no line shown as none', async () => {
    seen.folders = [summary('team')]
    seen.fail = { status: 403, detail: 'not yours' }
    const m = await open(folderWindow(false))
    expect(m.find('folder-list-unread')?.textContent).toContain('not yours')
    expect(m.find('folder-no-lines')).toBeNull()
    expect(m.find('folder-no-list')).toBeNull()
  })

  it.each([403, 404, 500])('keeps the lines it read over a later %i only when that is no refusal', async (status) => {
    seen.folders = [summary('team')]
    seen.list = folderList([everyone('view')])
    const m = await open(folderWindow(true))
    seen.listStatus = status
    await press(m, 'folder-remove-all')
    await m.settle()
    expect(m.find('folder-list-unread')).not.toBeNull()
    for (const id of ['folder-lines', 'folder-level-all', 'folder-remove-all', 'principal-picker', 'folder-delete']) {
      expect(m.find(id) !== null, id).toBe(status === 500)
    }
  })
})
