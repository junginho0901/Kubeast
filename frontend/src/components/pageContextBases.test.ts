import { afterEach, describe, expect, it, vi } from 'vitest'

// A screen has one base layer and the server reads one: a second base registered by a tab or a part under the page is dropped without a
// word. The real provider and the real hook run here (renderTest.ts) with layers the test names; the layers of the Alerts tabs and the
// traces RED table are read in the modules that own them (modules/dashboards/pageContextLayers.test.ts, pages/alerts/incidentsBase.test.ts).

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key, i18n: { language: 'en' } }) }))

import { srcSources } from '@/testing/srcFiles'
import type { AIContextInput } from '@/hooks/useAIContext'
import { inbox, screen, unmountScreen } from '@/testing/pageContextScreen'
import { NOTICE_SOURCES } from './PageContext'

// a part of the page under the Alerts screen, as the Rules tab's layer is
const rules: AIContextInput = { source: 'AlertRules', part: true, summary: 'Alert rules of cluster c1: could not be read (prom down)', data: { screen: 'alert-rules', cluster: 'c1', state: 'failed' } }
const version: AIContextInput = { source: 'DashboardVersion', part: true, summary: 'Version 3 of dashboard d1 could not be read: store down', data: { screen: 'dashboard_history_version', dashboard_id: 'd1', version: 3, state: 'failed' } }

afterEach(async () => { await unmountScreen(); vi.restoreAllMocks() })

describe('a second base layer', () => {
  it('is told as a part of the page before any window, and reported where it is built, once', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const window: AIContextInput = { source: 'AlertDetailModal', summary: 'alert — HighCPU', data: {} }
    const snap = await screen('/alerts', [inbox, window, { source: 'base', summary: 'Alert rules of cluster c1: 2 rules', data: {} }])
    expect(snap.base?.summary).toBe(inbox.summary)
    expect(snap.overlays.map((l) => l.source)).toEqual(['PageBase', 'AlertDetailModal'])
    expect(said).toHaveBeenCalledTimes(1)
    expect(String(said.mock.calls[0][0])).toContain('Alert rules of cluster c1')
  })

  it('is not said of one base', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await screen('/alerts', [inbox])
    expect(said).not.toHaveBeenCalled()
  })
})

describe('the layer on top', () => {
  const window: AIContextInput = { source: 'AlertDetailModal', summary: 'alert — HighCPU', data: {} }
  it('is a window, not a part of the page, whichever was registered last', async () => {
        for (const order of [[inbox, window, rules], [inbox, rules, window]]) {
      const snap = await screen('/alerts', order)
      expect(snap.overlays.map((l) => l.source)).toEqual(['AlertRules', 'AlertDetailModal'])
      await unmountScreen()
    }
  })
  it('is the window with a notice and a part before it', async () => {
    const snap = await screen('/dashboards/d1/history', [inbox, window, version, { source: 'RefreshFailure', summary: 'Refresh failed', data: {} }])
    expect(snap.overlays.map((l) => l.source)).toEqual(['RefreshFailure', 'DashboardVersion', 'AlertDetailModal'])
  })
})

describe('the kind of each layer sent', () => {
  const window: AIContextInput = { source: 'AlertDetailModal', summary: 'alert — HighCPU', data: {} }
  it('tells a window, a part and a notice apart, and none on the base', async () => {
        const snap = await screen('/alerts', [inbox, window, rules, { source: 'RefreshFailure', summary: 'Refresh failed', data: {} }])
    expect(snap.overlays.map((l) => [l.source, l.kind])).toEqual([['RefreshFailure', 'notice'], ['AlertRules', 'part'], ['AlertDetailModal', 'window']])
    expect(snap.base?.kind).toBeUndefined()
  })
  it('is a part with no window open', async () => {
    const snap = await screen('/alerts', [inbox, rules])
    expect(snap.overlays.map((l) => l.kind)).toEqual(['part'])
  })
})

describe('the layers of every screen', () => {
  // a layer under a source of its own is a notice (NOTICE_SOURCES), a window (listed here) or a part of the page (`part: true` beside its
  // source); a new source is none of them until it is put in one, so it cannot be told as the window on top by default
  const WINDOWS = new Set([
    'PanelEditor', 'TraceDrawer', 'AlertDetailModal', 'RelatedPanels',
    'InvestigationModal', 'ResourceDetailDrawer', 'DeleteConfirm', 'ResourceYamlCreateDialog', 'ConfirmDialog', 'NetworkPolicyCheckModal',
    'DetailUnreadable', 'PodInfo', 'NamespaceInfo', 'WorkloadInfo', 'NodeInfo', 'WorkloadDialogs', 'ContainerResizeModal', 'NodeActions',
    'WorkloadActionDialog', 'HygieneSignoffWindow', 'NamespaceCreateDialog', 'OptimizationModal', 'StorageModal', 'ResourceModal', 'IssuesModal',
    'BulkActionDialog', 'GoToWindow', 'YamlPreview', 'PodDeleteModal', 'PodDetailModal', 'HelmRevisionDetail', 'HelmUpgradePreview', 'HelmUninstallModal', 'HelmTestResult', 'HelmRollbackModal',
    'access-review-role-permissions', // a dialog of an admin screen, which the chat never reads (privateScreens)
  ])
  const files = () => srcSources().filter((f) => /AIContextInput|useAIContext|useNoticeLayer/.test(f.text))
  // Every `source:` written beside a `summary:` is a layer. Its name is read as a literal (hyphens too, with or without a comma after it,
  // `part: true` on the same line or the next); one that is not a literal is named here with why it is no layer of a screen, or it fails.
  const NOT_LITERAL = new Set([
    'hooks/useAIContext.ts: input.source ?? \'base\'', // the hook itself
    'hooks/useMetricsNotRead.ts: METRICS_NOT_READ', // a name in NOTICE_SOURCES
    'hooks/useResourceDetailOverlay.ts: `${kind}Info`', // the kind's window, each in WINDOWS
    'components/resource-detail/DescribeFailure.tsx: source', // useNoticeLayer's argument, always a name of NOTICE_SOURCES
    'components/resource-detail/NetworkPolicyCheckModal.tsx: res.source.ref', // a field of the layer's data
    'pages/alerts/AlertInbox.tsx: r.source || undefined', // a field of a row in the layer's data
  ])
  const layers = () =>
    files().flatMap((f) =>
      [...f.text.matchAll(/\bsource:\s*('[^'\n]*'(?: as const)?|`[^`\n]*`|[^\n,]+?)\s*(?:,|\}|\n|$)/g)]
        .filter((m) => /\bsummary\b/.test(f.text.slice(Math.max(0, m.index! - 160), m.index! + 260)))
        .map((m) => {
          const tail = f.text.slice(m.index! + m[0].length - 1, m.index! + m[0].length + 80)
          const literal = /^'([\w-]+)'(?: as const)?$/.exec(m[1])
          return { file: f.rel, value: m[1], name: literal ? literal[1] : null, part: /^[^}\n]*(?:\n\s*)?[^}\n]*\bpart:\s*true/.test(tail) }
        }),
    )
  it('reads every layer name it finds', () => {
    const unread = layers().filter((x) => x.name === null && !/^string\b/.test(x.value) && !NOT_LITERAL.has(`${x.file.replace(/^src\//, '')}: ${x.value}`))
    expect(unread.map((x) => `${x.file}: ${x.value}`)).toEqual([])
    expect(layers().filter((x) => x.name).length).toBeGreaterThan(40)
  })
  it('say what each source is', () => {
    const open = layers().filter((x) => x.name && x.name !== 'base' && !x.part && !WINDOWS.has(x.name) && !NOTICE_SOURCES.has(x.name))
    expect(layers().filter((x) => x.part).length).toBeGreaterThan(14)
    expect(open.map((x) => `${x.file}: ${x.name}`)).toEqual([])
  })
  it('keeps no source in both lists', () => {
    const parts = new Set(layers().filter((x) => x.part).map((x) => x.name))
    expect([...parts].filter((x) => x && (WINDOWS.has(x) || NOTICE_SOURCES.has(x)))).toEqual([])
  })
})
