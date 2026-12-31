import { afterEach, describe, expect, it, vi } from 'vitest'

// A write refused because "view only" was turned on while the screen was open: notes, "Add to dashboard", the history
// screen and the trash say it in the console's words and read again.

const seen = vi.hoisted(() => ({ lists: 0, noNotes: false }))
const refused = vi.hoisted(() => async () => {
  throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'view only', code: 'dashboard_view_only' } } })
})
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('./strings', () => ({}))
vi.mock('./ai/AskNote', () => ({ default: () => null }))
vi.mock('@/components/ui/DateTextInput', () => ({ DateTextInput: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown; footerStart?: unknown; footer?: unknown }) => [props.children ?? null, props.footerStart ?? null, props.footer ?? null] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } }) } }))
vi.mock('./handAnnotations', async (original) => ({
  ...(await original<typeof import('./handAnnotations')>()),
  handAnnotationsApi: {
    list: async () => ({ annotations: seen.noNotes ? [] : [{ id: 'n1', time: '2026-12-01T01:00:00Z', text: 'rolled', tags: [], author_user_id: 'u1', created_at: '2026-12-01T01:00:00Z' }], more: false }),
    create: refused,
    remove: refused,
  },
}))
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  readList: async () => {
    seen.lists++
    return { items: [{ id: 'd1', name: 'd1', title: 'Ops', folder: '', tags: [], scope: { cluster: 'c1' }, visibility: 'shared', owner_user_id: 'u2', version: 1, updated_at: '' }], total: 1, more: false }
  },
  dashboardsApi: { restore: refused, update: refused, validate: async () => ({ valid: true, problems: [] }), versions: async () => ({ items: [] }) },
}))
vi.mock('./explore/addToDashboard', async (original) => ({ ...(await original<typeof import('./explore/addToDashboard')>()), addToDashboard: refused }))
vi.mock('./trash', async (original) => ({
  ...(await original<typeof import('./trash')>()),
  trashApi: {
    list: async () => ({ items: [{ id: 'd1', title: 'Ops', folder: '', scope: { cluster: 'c1' }, deleted_at: '2026-12-01T00:00:00Z', purge_at: '2027-01-01T00:00:00Z' }], total: 1, more: false, keep_days: 30 }),
    undelete: refused,
  },
}))

import { act, createElement, type ReactElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { ConfirmContext } from '@/services/confirm'
import { mount, type Mounted } from './renderTest'
import NotesBar from './NotesBar'
import TrashTab from './TrashTab'
import AddToDashboardDialog from './explore/AddToDashboardDialog'
import { HistoryView } from './DashboardHistoryPage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.lists = 0
  seen.noNotes = false
})

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
const inside = (qc: QueryClient, el: ReactElement) => createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc },
  createElement(ConfirmContext.Provider, { value: () => Promise.resolve(true) }, el)))
async function open(qc: QueryClient, el: ReactElement) {
  mounted = await mount(inside(qc, el))
  await mounted.settle()
  return mounted
}

describe('a note refused because "view only" was turned on', () => {
  const bar = (mayWrite: boolean) => createElement(NotesBar, { dashboardId: 'd1', fromMs: Date.parse('2026-12-01T00:00:00Z'), toMs: Date.parse('2026-12-01T12:00:00Z'), mayWrite, defaultOpen: true, live: false })
  const said = (key: string) => `${key} ${JSON.stringify({ reason: 'dashboards.viewOnly.ask' })}`

  it('says so when one is added, reads the dashboard again, and keeps the line once the form is gone', async () => {
    // with no note in the range the bar of a reader is nothing at all, unless it has a refusal to say
    seen.noNotes = true
    const qc = client()
    const reread = vi.spyOn(qc, 'invalidateQueries')
    const m = await open(qc, bar(true))
    await m.change(m.find('dashboard-note-text'), 'deploy')
    await act(async () => { (m.props(m.find('dashboard-note-form')).onSubmit as (e: object) => void)({ preventDefault() {} }) })
    await m.settle()
    expect(m.find('dashboard-notes-error')?.textContent).toBe(said('dashboards.notes.addFailed'))
    expect(reread).toHaveBeenCalledWith({ queryKey: ['dashboards', 'one', 'd1'] })
    await m.render(inside(qc, bar(false)))
    expect(m.find('dashboard-note-form')).toBeNull()
    expect(m.find('dashboard-notes-error')?.textContent).toBe(said('dashboards.notes.addFailed'))
  })

  it('says so when one is removed', async () => {
    const qc = client()
    const reread = vi.spyOn(qc, 'invalidateQueries')
    const m = await open(qc, bar(true))
    await m.click(m.find('dashboard-note-remove'))
    await m.settle()
    expect(m.find('dashboard-notes-error')?.textContent).toBe(said('dashboards.notes.removeFailed'))
    expect(reread).toHaveBeenCalledWith({ queryKey: ['dashboards', 'one', 'd1'] })
  })
})

describe('"Add to dashboard" refused because "view only" was turned on', () => {
  it('says so and reads the list again', async () => {
    const m = await open(client(), createElement(AddToDashboardDialog, {
      panel: { kind: 'timeseries', queries: [{ refId: 'A', expr: 'up' }] }, cluster: 'c1', range: { from: 'now-1h', to: 'now' }, defaultTitle: 'up', mayWrite: () => true, onClose: () => undefined,
    }))
    expect(seen.lists).toBe(1)
    await m.click(m.find('explore-add-target'))
    await m.click(m.find('explore-add-save'))
    await m.settle()
    expect(m.find('explore-add-failed')?.textContent).toBe(`dashboards.explore.add.failed ${JSON.stringify({ reason: 'dashboards.viewOnly.ask' })}`)
    expect(seen.lists).toBe(2)
  })
})

describe('the history screen once "view only" is on', () => {
  const envelope = {
    dashboard: { apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { id: 'd1', name: 'ops', title: 'Ops', tags: ['template:t1'], scope: { cluster: 'c1' }, version: 3 }, spec: { time: { from: 'now-1h', to: 'now' }, panels: {}, layout: {} } },
    visibility: 'shared', owner_user_id: 'u2', created_at: '', updated_at: '', can_edit: true,
  }
  async function history() {
    const qc = client()
    qc.setQueryData(['dashboards', 'templates'], { items: [{ id: 't1', title: 'T', description: '', tags: [], requires: [], panels: 0, dashboard: envelope.dashboard }], tag_prefix: 'template:' })
    const reread = vi.spyOn(qc, 'invalidateQueries')
    const m = await open(qc, createElement(HistoryView, { id: 'd1', envelope: envelope as never, versions: [{ version: 2, author_user_id: 'u2', message: '', created_at: '2026-12-01T00:00:00Z' }], loading: false, refreshing: false, onRefresh: () => undefined }))
    return { m, reread }
  }

  it.each([
    ['a restore', 'history-restore', 'history-restore-confirm', 'history-restore-failed'],
    ['going back to the template', 'history-back-to-template', 'history-back-confirm', 'history-back-failed'],
  ])('reads the dashboard again after %s is refused', async (_what, start, confirm, failed) => {
    const { m, reread } = await history()
    await m.click(m.find(start))
    await m.click(m.find(confirm))
    await m.settle()
    expect(m.find(failed)?.textContent).toBe('dashboards.viewOnly.ask')
    expect(reread).toHaveBeenCalledWith({ queryKey: ['dashboards', 'one', 'd1'] })
  })
})

describe('a restore from the trash refused because "view only" was turned on', () => {
  it('says so in the console\'s words', async () => {
    const m = await open(client(), createElement(TrashTab))
    await m.click(m.find('trash-restore'))
    await m.settle()
    expect(m.find('trash-failure')?.textContent).toBe(`dashboards.trash.restoreFailed ${JSON.stringify({ reason: 'dashboards.viewOnly.ask' })}`)
  })
})
