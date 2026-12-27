import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { byTestId, propsOf, type FakeNode } from '@/testing/fakeDom'
import UpgradePreviewModal from './UpgradePreviewModal'

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())
const helm = vi.hoisted(() => ({ upgradeValues: vi.fn(), getRelease: vi.fn() }))
vi.mock('@/services/api', () => ({ api: { helm } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => createElement('div', null, children, footer) }))
vi.mock('@/components/ui/Box', () => ({ Box: ({ children }: { children: ReactNode }) => createElement('div', { 'data-testid': 'no-diff' }, children) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/services/createdNoticeStore', () => ({ announceDone: () => {}, clearDone: () => {} }))
vi.mock('./DiffView', () => ({ default: () => null }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: { revision?: number }) => (o?.revision !== undefined ? `${key}:${o.revision}` : key) }) }))

const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)) })

describe('a save of a failed revision\'s values that fails again', () => {
  it('names the revision that failed now, not the one before it', async () => {
    let release = { revision: 3, status: 'failed' }
    helm.getRelease.mockImplementation(async () => ({ ...release }))
    helm.upgradeValues.mockImplementation(async () => {
      release = { revision: 4, status: 'failed' }
      throw { response: { status: 504, data: { code: 'hook_timeout', detail: 'd' } } }
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['helm-release', 'a', 'b'], release)
    const box = (document as unknown as { container: () => FakeNode }).container()
    const root = createRoot(box as unknown as HTMLElement)
    const preview = { dryRun: true, fromRevision: 3, fromStatus: 'failed', chartVersion: '1', diff: '' }
    await act(async () => { root.render(createElement(QueryClientProvider, { client }, createElement(UpgradePreviewModal, { namespace: 'a', name: 'b', values: 'x', preview, onClose: () => {}, onApplied: () => {} }))) })
    await wait()
    expect(byTestId(box, 'no-diff')!.textContent).toBe('helmReleaseDetail.upgrade.sameAsFailed:3')
    await act(async () => { propsOf(byTestId(box, 'helm-upgrade-confirm')!).onClick({ preventDefault() {}, stopPropagation() {} }) })
    await wait()
    await wait()
    expect(byTestId(box, 'no-diff')!.textContent).toBe('helmReleaseDetail.upgrade.sameAsFailed:4')
  })
})
