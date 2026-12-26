import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { byTestId, propsOf, type FakeNode } from '@/testing/fakeDom'
import UpgradePreviewModal from './UpgradePreviewModal'

// A save says which revision its preview was made of; told that the release moved, the window saves no more.

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())
const upgradeValues = vi.hoisted(() => vi.fn())
vi.mock('@/services/api', () => ({ api: { helm: { upgradeValues } } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => createElement('div', null, children, footer) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('./DiffView', () => ({ default: () => null }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

describe('a values save after another revision arrived', () => {
  it('sends the previewed revision, says nothing was saved and turns Apply off', async () => {
    upgradeValues.mockRejectedValue({ response: { status: 409, data: { code: 'release_moved', detail: 'the release has a newer revision' } } })
    const onApplied = vi.fn()
    const box = (document as unknown as { container: () => FakeNode }).container()
    const root = createRoot(box as unknown as HTMLElement)
    await act(async () => {
      root.render(createElement(QueryClientProvider, { client: new QueryClient() },
        createElement(UpgradePreviewModal, { namespace: 'team-a', name: 'app', values: 'a: 1\n', preview: { dryRun: true, fromRevision: 3, chartVersion: '1.0.0', diff: '-a' }, onClose: () => {}, onApplied })))
    })
    const apply = () => byTestId(box, 'helm-upgrade-confirm')!
    await act(async () => { propsOf(apply()).onClick({ preventDefault() {}, stopPropagation() {} }) })
    await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
    expect(upgradeValues).toHaveBeenCalledWith('team-a', 'app', { values: 'a: 1\n', dryRun: false, fromRevision: 3 })
    expect(box.textContent).toContain('helmReleaseDetail.upgrade.releaseMoved')
    expect(propsOf(apply()).disabled).toBe(true)
    expect(onApplied).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })
})
