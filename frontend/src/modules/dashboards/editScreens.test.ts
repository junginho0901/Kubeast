import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// the screens tell the floating chat through the page context, which the drawing here has none of (screenLayers.test.ts)
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { addDashboardsStrings, DASHBOARDS_CATALOGS } from './strings'
import type { Dashboard, DashboardEnvelope, ImportReport, VersionRow } from './model'
import { HistoryView, RestoreNote, VersionView, type VersionViewProps } from './DashboardHistoryPage'
import ImportReportView from './ImportReportView'
import DashboardImportPage, { ImportResult, PreviewResult } from './DashboardImportPage'
import VariablesEditor from './edit/VariablesEditor'
import SettingsEditor from './edit/SettingsEditor'
import { blankDashboard, settingsForm } from './edit/draft'

// The edit and history screens as they are drawn: the history with the current version and a Restore for each older
// one (only for a person who may write), the import report and the check's answers, the variables' order buttons and
// the settings a person who does not own the dashboard cannot change.

const i18n = i18next.createInstance()
const koI18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
  await koI18n.use(initReactI18next).init({ lng: 'ko', resources: { ko: { translation: ko } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(koI18n)
})

function draw(el: ReactElement, me?: object): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (me) qc.setQueryData(['me'], me)
  return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, el))))
}

const envelope: DashboardEnvelope = {
  dashboard: { apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { id: 'd1', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 }, spec: { time: { from: 'now-6h', to: 'now' }, panels: {}, layout: {} } },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
}
const versions: VersionRow[] = [
  { version: 3, author_user_id: 'u1', message: 'Restored version 1', created_at: '2026-12-03T00:00:00Z' },
  { version: 2, author_user_id: 'u2', message: '', created_at: '2026-12-02T00:00:00Z' },
  { version: 1, author_user_id: 'u1', message: 'Imported from Grafana', created_at: '2026-12-01T00:00:00Z' },
]
const writer = { id: 'u1', name: 'me', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } }
const reader = { id: 'u3', name: 'reader', permissions_matrix: { c1: ['resource.dashboard.read'] } }
const props = { id: 'd1', envelope, versions, loading: false, refreshing: false, onRefresh: () => {} }

describe('the history', () => {
  it('lists the kept versions newest first, the current one marked, a Restore for each older one', () => {
    const html = draw(createElement(HistoryView, props), writer)
    expect([...html.matchAll(/data-testid="history-row" data-version="(\d+)"/g)].map((m) => m[1])).toEqual(['3', '2', '1'])
    expect(html.match(/data-testid="history-current"/g)).toHaveLength(1)
    expect([...html.matchAll(/aria-label="(Restore version \d+)"/g)].map((m) => m[1])).toEqual(['Restore version 2', 'Restore version 1'])
    expect(html).toContain('History of Nodes')
    expect(html).toMatch(/<td[^>]*>.*?You<\/span><\/td>/)
    expect(html).toContain('>u2</span>')
    expect(html).toContain('<td class="px-4 py-3 text-fg-neutral-muted [overflow-wrap:anywhere]">-</td>')
    expect(html).toContain('href="/dashboards/d1"')
  })

  it('offers no Restore to a person who may only read it', () => {
    const html = draw(createElement(HistoryView, props), reader)
    expect(html).not.toContain('data-testid="history-restore"')
    expect(html.match(/data-testid="history-row"/g)).toHaveLength(3)
  })

  it("says the service's refusal, or a dashboard that is not there", () => {
    const err = (status: number) => ({ response: { status, data: { detail: 'You do not hold resource.dashboard.read on cluster c1' } } })
    expect(draw(createElement(HistoryView, { ...props, envelope: undefined, versions: undefined, oneError: err(403) }), writer)).toContain('You cannot read these dashboards: You do not hold resource.dashboard.read on cluster c1')
    expect(draw(createElement(HistoryView, { ...props, envelope: undefined, versions: undefined, oneError: err(404) }), writer)).toContain('No dashboard has this id, or it is someone else&#x27;s private dashboard.')
  })

  it('offers a View of each version, also to a person who may only read it, none pressed at first', () => {
    const html = draw(createElement(HistoryView, props), reader)
    expect([...html.matchAll(/aria-pressed="false" aria-label="(View version \d+)" data-testid="history-view" class="[^"]*btn-row[^"]*">View</g)].map((m) => m[1]))
      .toEqual(['View version 3', 'View version 2', 'View version 1'])
    expect(html).not.toContain('data-testid="history-version"')
  })
})

describe('a kept version', () => {
  const current = envelope.dashboard
  const v1: Dashboard = { ...current, metadata: { ...current.metadata, title: 'Nodes, first', version: 1 }, spec: { ...current.spec, refresh: '30s' } }
  const view = (p: Partial<VersionViewProps>) => draw(createElement(VersionView, { version: 1, current, loading: false, onClose: () => {}, ...p }))
  const section = (html: string) => html.slice(html.indexOf('data-testid="history-version"'))

  it('shows what differs from the current version, then its JSON, read only', () => {
    const html = view({ answer: { version: 1, dashboard: v1 } })
    expect(html).toMatch(/<h2 id="[^"]+" class="[^"]*">Version 1<\/h2>/)
    expect(html).toContain('What differs from the current version (3)')
    expect(html).toContain('<caption class="sr-only">Differences between version 1 and the current version</caption>')
    expect([...html.matchAll(/data-testid="history-diff-row" data-kind="(\w+)"><td[^>]*>([^<]+)<\/td><td[^>]*>([^<]+)<\/td><td[^>]*>([^<]+)<\/td><td[^>]*>([^<]+)<\/td>/g)].map((m) => m.slice(1)))
      .toEqual([
        ['changed', 'Changed', 'metadata.title', '&quot;Nodes, first&quot;', '&quot;Nodes&quot;'],
        ['removed', 'Removed since', 'spec.refresh', '&quot;30s&quot;', '-'],
      ])
    expect(html).toMatch(/<pre tabindex="0" aria-label="The JSON of version 1" class="[^"]*overflow-auto[^"]*" data-testid="history-version-json">/)
    expect(html).toContain('&quot;title&quot;: &quot;Nodes, first&quot;')
    expect(html).not.toMatch(/<input|<textarea|<select|history-restore/)
    expect(html).toMatch(/data-testid="history-version-close" class="[^"]*">Close<\/button>/)
  })

  it('says a version the same as the current one, its wait, one no longer kept and a failure in the service\'s words', () => {
    expect(view({ answer: { version: 3, dashboard: current }, version: 3 })).toContain('The same as the current version.')
    // the shared loading block holds its room and says nothing for a moment
    expect(view({ loading: true })).toMatch(/role="status"[^>]*data-stage="quiet"/)
    const err = (status: number) => ({ response: { status, data: { detail: 'The dashboard keeps no version 1' } } })
    expect(section(view({ error: err(404) }))).toMatch(/role="alert"[^>]*>The service no longer keeps this version.<\/p>/)
    expect(view({ error: err(503) })).toContain('Could not read the version: The dashboard keeps no version 1')
    expect(view({ error: err(503) })).not.toContain('history-version-json')
  })

  it('reads the version in Korean too', () => {
    const html = draw(createElement(I18nextProvider, { i18n: koI18n }, createElement(VersionView, { version: 1, current, loading: false, onClose: () => {}, answer: { version: 1, dashboard: v1 } })))
    const words = DASHBOARDS_CATALOGS.ko.dashboards.history
    expect(html).toContain(words.diff.replace('{{current}}', '3'))
    expect(html).toContain(`>${words.changed}</td>`)
    expect(html).toContain(`>${words.removed}</td>`)
    expect(html).not.toContain('Removed since')
  })
})

describe('the import screen', () => {
  const clusters = [{ id: 'c1', display_name: 'One' }, { id: 'c2', display_name: '' }]
  const drawImport = (currentCluster: string, list = clusters) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['clusters-accessible'], list)
    const cluster = { currentCluster, setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false }
    return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc },
      createElement(ClusterContext.Provider, { value: cluster }, createElement(I18nextProvider, { i18n }, createElement(DashboardImportPage))))))
  }
  const chosen = (html: string) => /data-testid="import-cluster"[^>]*>.*?<span class="truncate">([^<]*)<\/span>/.exec(html)?.[1]

  it("starts on the console's cluster and says what 'every cluster' asks (the choices are in importClusterChoices.test.ts)", () => {
    const html = drawImport('c2')
    expect(chosen(html)).toBe('c2')
    expect(html).toContain('Picked on the dashboard asks the write permission on every cluster: pick one cluster if you hold it there only.')
  })

  it('starts on every cluster while the console has none, and on its cluster before the list answers', () => {
    expect(chosen(drawImport(''))).toBe('Picked on the dashboard')
    expect(chosen(drawImport('c1', []))).toBe('c1')
  })
})

describe('the import report', () => {
  const report: ImportReport = {
    panels: 12,
    preserved: ['panels[0].pluginVersion', 'graphTooltip'],
    dropped: ['id', 'version'],
    adjusted: [{ path: 'panels[2].fieldConfig.defaults.color.fixedColor', reason: '#ff0000 drawn as the theme colour state-crit (original kept)' }],
    unsupported: [],
  }

  it('says the counts, each finding at its path, and None for an empty list', () => {
    const html = draw(createElement(ImportReportView, { report, renamedFrom: 'nodes', name: 'nodes-2' }))
    expect(html).toContain('12 panels. 1 adjusted to draw, 0 not drawn yet, 2 left out, 2 kept for export.')
    expect(html).toContain('nodes was taken in the folder: named nodes-2.')
    expect(html).toContain('<code class="font-mono text-fg-neutral-muted">panels[2].fieldConfig.defaults.color.fixedColor</code> <span class="text-fg-neutral">#ff0000 drawn as the theme colour state-crit (original kept)</span>')
    expect(html).toMatch(/data-testid="import-unsupported"><h3[^>]*>Not drawn yet \(0\)<\/h3><p[^>]*>[^<]+<\/p><p[^>]*>None<\/p>/)
    expect(html).toMatch(/<details data-testid="import-dropped" open="" class="accordion disclosure[^"]*">/)
    expect(html).toMatch(/<details data-testid="import-preserved" class="accordion disclosure[^"]*">/)
    expect(html).toContain('<li class="[overflow-wrap:anywhere]">graphTooltip</li>')
  })

  it('shows what a check would store, or what it would refuse, or that the service checks nothing before an import', () => {
    const doc = { ...envelope.dashboard, spec: { ...envelope.dashboard.spec, panels: { a: { kind: 'text' }, b: { kind: 'stat' } }, variables: [{ name: 'ns', kind: 'custom' }] } }
    const valid = draw(createElement(PreviewResult, { check: { kind: 'preview', preview: { valid: true, problems: [], dashboard: doc, visibility: 'private', report } } }))
    expect(valid).toContain('The import would store Nodes as nodes: 2 panels, 1 variables.')
    expect(valid).toContain('data-testid="import-report"')
    const refused = draw(createElement(PreviewResult, { check: { kind: 'preview', preview: { valid: false, problems: [{ path: 'metadata.title', message: 'must be at most 100 characters' }], dashboard: doc, visibility: 'private', report } } }))
    expect(refused).toContain('The import would be refused:')
    expect(refused).toContain('<code class="font-mono text-fg-neutral">metadata.title</code>: must be at most 100 characters')
    const barred = draw(createElement(PreviewResult, { check: { kind: 'preview', preview: { valid: true, problems: [], refusals: [{ code: 'dashboard_folder', path: 'metadata.folder', message: 'You may not put a dashboard into this folder' }], dashboard: doc, visibility: 'shared', report } } }))
    expect(barred).toContain('You may not put a dashboard into this folder')
    expect(barred).not.toContain('import-preview-valid')
    expect(draw(createElement(PreviewResult, { check: { kind: 'noPreview' } }))).toContain('This service does not check an import before storing it: the report comes after the import.')
    expect(draw(createElement(PreviewResult, { check: null }))).toBe('')
  })

  it("says why an import was not stored, in the service's words", () => {
    expect(draw(createElement(ImportResult, { result: { kind: 'nameTaken', reason: 'The names "x" to "x-10" of folder "" are taken: send the name to give it' } }))).toMatch(/role="alert"[^>]*data-kind="nameTaken">Not imported: The names &quot;x&quot; to &quot;x-10&quot;/)
    expect(draw(createElement(ImportResult, { result: { kind: 'invalid', problems: [{ path: 'grafana', message: 'is not a dashboard' }] } }))).toContain('The service did not take this dashboard:')
  })
})

describe('the variables tab', () => {
  it('lists the variables in their order, with up and down for each that can move and a name on every button', () => {
    const html = draw(createElement(VariablesEditor, { variables: [{ name: 'cluster', kind: 'cluster' }, { name: 'ns', kind: 'query', label: 'Namespace' }, { name: 'pod', kind: 'query' }], onChange: () => {}, cluster: 'c1' }))
    expect([...html.matchAll(/<button[^>]*aria-label="([^"]+)"[^>]*>/g)].map((m) => m[1]).slice(0, 4)).toEqual(['Move cluster up', 'Move cluster down', 'Edit cluster', 'Remove cluster'])
    const off = (html.match(/<button[^>]*>/g) ?? []).filter((b) => b.includes('disabled=""')).map((b) => /aria-label="(Move [^"]+)"/.exec(b)?.[1]).filter(Boolean)
    expect(off).toEqual(['Move cluster up', 'Move pod down'])
    expect(html).toContain('<caption class="sr-only">Variables</caption>')
  })
})

describe('the settings tab', () => {
  it("keeps a saved name, and a dashboard's visibility and cluster to its owner", () => {
    const d = { ...envelope.dashboard }
    const html = draw(createElement(SettingsEditor, { form: settingsForm(d, 'shared'), problems: [], onChange: () => {}, isNew: false, ownsIt: false, clusters: [{ id: 'c1', name: 'prod' }] }))
    expect(html).toMatch(/readOnly=""|readonly=""/)
    expect(html.match(/<button[^>]*disabled=""[^>]*data-testid="settings-visibility-/g)).toHaveLength(2)
    expect(html).toContain('Only the dashboard&#x27;s owner changes this.')
    expect(html).toMatch(/data-testid="settings-cluster-kept"[^>]* value="prod"/)
    expect(html).not.toContain('data-testid="settings-cluster"')
  })

  it('puts the note of the linked library items under "View only" alone', () => {
    const notice = createElement('p', { 'data-testid': 'link-notice' }, 'linked')
    const html = (editAccess: 'inherit' | 'owner') => draw(createElement(SettingsEditor, { form: { ...settingsForm({ ...envelope.dashboard }, 'shared'), cluster: 'c1', editAccess }, problems: [], onChange: () => {}, isNew: false, ownsIt: true, mayLock: true, accessOffered: true, clusters: [], linkNotice: notice }))
    expect(html('owner')).toContain('data-testid="link-notice"')
    expect(html('inherit')).not.toContain('data-testid="link-notice"')
  })

  it('says a problem next to its field and marks the field', () => {
    const html = draw(createElement(SettingsEditor, { form: { ...settingsForm(blankDashboard(), 'private'), name: 'Bad' }, problems: [{ field: 'name', code: 'slug' }], onChange: () => {}, isNew: true, ownsIt: true, clusters: [] }))
    const input = /<input[^>]*data-testid="settings-name"[^>]*>/.exec(html)?.[0] ?? ''
    expect(input).toContain('aria-invalid="true"')
    const describedBy = /aria-describedby="([^"]+)"/.exec(input)?.[1].split(' ') ?? []
    expect(describedBy.some((id) => html.includes(`id="${id}" class="text-xs text-fg-critical" data-testid="field-problem">Lower-case letters, digits and dashes, at most 63.`))).toBe(true)
  })
})

describe('a folder that is shut', () => {
  it('says that its owner or an administrator changes it', () => {
    const html = draw(createElement(SettingsEditor, { form: settingsForm({ ...envelope.dashboard }, 'private'), problems: [], onChange: () => {}, isNew: false, ownsIt: true, mayLock: true, clusters: [], folderOpen: false }))
    expect(html).toContain('data-testid="settings-folder"')
    expect(html).toContain('Only the owner or an administrator can change this.')
  })
})

describe("the restore's window", () => {
  const dialog = (keeps: boolean) => draw(createElement(RestoreNote, { id: 'note', version: 1, next: 4, keeps }), writer).replaceAll('<!-- -->', '')

  it('says to a person who is not the owner that the name, folder and visibility stay as they are', () => {
    expect(dialog(true)).toContain('Version 1 is saved again as version 4. The versions in between stay in the list. Its name, folder and visibility stay as they are now: only its owner changes them.')
  })

  it('says nothing of them to the owner, whose restore brings back the version as it was', () => {
    expect(dialog(false)).toContain('Version 1 is saved again as version 4. The versions in between stay in the list.</p>')
    expect(dialog(false)).not.toContain('only its owner changes them')
  })

  it('tells the owner that the folder stays, where the server keeps folders apart', () => {
    const html = draw(createElement(RestoreNote, { id: 'note', version: 1, next: 4, keeps: false, keepsFolder: true }), writer).replaceAll('<!-- -->', '')
    expect(html).toContain('The versions in between stay in the list. The folder stays as it is now.')
  })
})
