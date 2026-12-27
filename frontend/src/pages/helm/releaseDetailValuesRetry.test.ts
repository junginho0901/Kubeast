import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { byTestId, propsOf, walk, type FakeNode } from '@/testing/fakeDom'
import HelmReleaseDetailPage from './ReleaseDetail'

// A values change that ended failed leaves its values as the release's newest ones: the Values tab, opened again, must
// still offer to preview and apply them.

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())
const helm = vi.hoisted(() => ({ getRelease: vi.fn(), getSection: vi.fn(), upgradeValues: vi.fn() }))
const perms = vi.hoisted(() => ({ upgrade: true }))
vi.mock('@/services/api', () => ({ api: { helm } }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: (p: string) => p !== 'resource.helm.upgrade' || perms.upgrade }) }))
vi.mock('@/services/useHelmWatchList', () => ({ useHelmWatchList: () => {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
// the applied change's notice needs the app's snackbar provider
vi.mock('@/components/CreatedNotice', () => ({ CreatedNotice: () => null }))
vi.mock('@/components/ui/PageShell', () => ({ default: ({ children }: { children: ReactNode }) => createElement('div', null, children) }))
vi.mock('@/components/ui/PageHead', () => ({ PageHead: () => null }))
vi.mock('@/components/ui/Tabs', () => ({ Tabs: ({ tabs, onValueChange }: any) => createElement('div', null, tabs.map((x: any) => createElement('button', { key: x.value, 'data-testid': `tab-${x.value}`, onClick: () => onValueChange(x.value) }, x.value))) }))
vi.mock('./tabs/OverviewTab', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => createElement('div', { 'data-testid': 'dialog' }, children, footer) }))
vi.mock('./modals/DiffView', () => ({ default: () => null }))
vi.mock('@/components/monaco/CodeEditor', () => ({ default: (p: any) => createElement('textarea', { 'data-testid': 'editor', onClick: () => p.onChange?.('v: two\n') }) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

let release = { name: 'b', namespace: 'a', revision: 3, status: 'deployed' }
let stored = 'v: one\n'
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)) })
async function open() {
  const box = (document as unknown as { container: () => FakeNode }).container()
  const root = createRoot(box as unknown as HTMLElement)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: ['/helm/releases/a/b'] }, createElement(QueryClientProvider, { client },
      createElement(Routes, null, createElement(Route, { path: '/helm/releases/:namespace/:name', element: createElement(HelmReleaseDetailPage) })))))
  })
  await wait()
  return box
}
const click = async (n: FakeNode) => { await act(async () => { propsOf(n).onClick({ preventDefault() {}, stopPropagation() {} }) }); await wait() }
const button = (box: FakeNode, text: string) => walk(box).find((n) => n.nodeName.toLowerCase() === 'button' && n.textContent.includes(text))
const preview = (box: FakeNode) => byTestId(box, 'helm-upgrade')!
const editValues = async (box: FakeNode) => {
  await click(byTestId(box, 'tab-values')!)
  await click(button(box, 'upgrade.edit')!)
}

beforeEach(() => {
  release = { name: 'b', namespace: 'a', revision: 3, status: 'deployed' }
  stored = 'v: one\n'
  perms.upgrade = true
  helm.getRelease.mockReset().mockImplementation(async () => ({ ...release }))
  helm.getSection.mockReset().mockImplementation(async () => ({ content: stored }))
  helm.upgradeValues.mockReset()
})

describe('the Values tab after a values change ended failed', () => {
  it('previews and applies the same values once the window is closed and the tab opened again', async () => {
    const box = await open()
    await editValues(box)
    expect(propsOf(preview(box)).disabled).toBe(true)
    await click(byTestId(box, 'editor')!)
    helm.upgradeValues.mockResolvedValueOnce({ dryRun: true, fromRevision: 3, fromStatus: 'deployed', chartVersion: '1', diff: '-a' })
    await click(preview(box))
    helm.upgradeValues.mockImplementationOnce(async () => {
      release = { ...release, revision: 4, status: 'failed' }
      stored = 'v: two\n'
      throw { response: { status: 504, data: { code: 'hook_timeout', detail: 'd' } } }
    })
    await click(byTestId(box, 'helm-upgrade-confirm')!)
    // close the window, give up the edit, leave the tab and come back
    await click(button(byTestId(box, 'dialog')!, 'upgrade.cancel')!)
    expect(byTestId(box, 'dialog')).toBeUndefined()
    await click(button(box, 'upgrade.cancel')!)
    await click(byTestId(box, 'tab-overview')!)
    const reads = helm.getRelease.mock.calls.length
    await editValues(box)
    expect(propsOf(preview(box)).disabled).toBe(false)
    expect(helm.getRelease.mock.calls.length).toBe(reads)

    helm.upgradeValues.mockResolvedValueOnce({ dryRun: true, fromRevision: 4, fromStatus: 'failed', chartVersion: '1' })
    await click(preview(box))
    expect(helm.upgradeValues.mock.calls.at(-1)![2]).toEqual({ values: 'v: two\n', dryRun: true })
    helm.upgradeValues.mockResolvedValueOnce({ dryRun: false, fromRevision: 4, chartVersion: '1' })
    await click(byTestId(box, 'helm-upgrade-confirm')!)
    expect(helm.upgradeValues.mock.calls.at(-1)![2]).toEqual({ values: 'v: two\n', dryRun: false, fromRevision: 4 })
  })

  it.each(['deployed', 'pending-upgrade'])('keeps Preview off for unchanged values of a %s release', async (status) => {
    release = { ...release, status }
    const box = await open()
    await editValues(box)
    expect(propsOf(preview(box)).disabled).toBe(true)
  })

  it('offers no edit and no preview without the permission', async () => {
    release = { ...release, status: 'failed' }
    perms.upgrade = false
    const box = await open()
    await click(byTestId(box, 'tab-values')!)
    expect(button(box, 'upgrade.edit')).toBeUndefined()
    expect(byTestId(box, 'helm-upgrade')).toBeUndefined()
  })
})
