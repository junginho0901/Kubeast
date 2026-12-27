import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { byTestId, propsOf, type FakeNode } from '@/testing/fakeDom'
import RollbackModal from './RollbackModal'
import UpgradePreviewModal from './UpgradePreviewModal'

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())
const helm = vi.hoisted(() => ({ upgradeValues: vi.fn(), rollback: vi.fn(), getRelease: vi.fn() }))
vi.mock('@/services/api', () => ({ api: { helm } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => createElement('div', null, children, footer) }))
vi.mock('@/components/ui/LoadingSection', () => ({ LoadingSection: () => null }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/services/createdNoticeStore', () => ({ announceDone: () => {}, clearDone: () => {} }))
vi.mock('./DiffView', () => ({ default: () => null }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const key = ['helm-release', 'a', 'b']
let release = { revision: 3, status: 'deployed' }
const hookTimeout = { response: { status: 504, data: { code: 'hook_timeout', detail: 'd' } } }
const screenTimeout = { code: 'ECONNABORTED', message: 'timeout of 55000ms exceeded' }

const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)) })
async function mount(el: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(key, release)
  const box = (document as unknown as { container: () => FakeNode }).container()
  const root = createRoot(box as unknown as HTMLElement)
  await act(async () => { root.render(createElement(QueryClientProvider, { client }, el)) })
  await wait()
  return { box, client }
}
const click = async (n: FakeNode) => { await act(async () => { propsOf(n).onClick({ preventDefault() {}, stopPropagation() {} }) }); await wait() }

const windows = [
  { name: 'the values change window', button: 'helm-upgrade-confirm', write: helm.upgradeValues,
    el: () => createElement(UpgradePreviewModal, { namespace: 'a', name: 'b', values: 'x', preview: { dryRun: true, fromRevision: 3, chartVersion: '1', diff: '-a' }, onClose: () => {}, onApplied: () => {} }) },
  { name: 'the rollback window', button: 'helm-rollback-confirm', write: helm.rollback,
    el: () => createElement(RollbackModal, { namespace: 'a', name: 'b', targetRevision: 1, onClose: () => {} }) },
]

beforeEach(() => {
  release = { revision: 3, status: 'deployed' }
  helm.getRelease.mockReset().mockImplementation(async () => ({ ...release }))
  helm.upgradeValues.mockReset()
  helm.rollback.mockReset().mockResolvedValue({ diff: '-a', fromRevision: 3 })
})

describe.each(windows)('$name after a write that ran out of time', ({ button, write, el }) => {
  const fail = async (err: unknown, after: { revision: number; status: string }) => {
    const mounted = await mount(el())
    write.mockImplementation(async () => { release = after; throw err })
    await click(byTestId(mounted.box, button)!)
    return { ...mounted, disabled: () => propsOf(byTestId(mounted.box, button)!).disabled }
  }

  it('is offered again once the release is read as ended failed', async () => {
    const { disabled } = await fail(hookTimeout, { revision: 4, status: 'failed' })
    expect(disabled()).toBe(false)
  })

  it.each([['the hook limit', hookTimeout], ['the screen limit', screenTimeout]])('is not offered while the release is pending (%s), and is once it failed', async (_, err) => {
    const { client, disabled } = await fail(err, { revision: 4, status: 'pending-upgrade' })
    expect(disabled()).toBe(true)
    release = { revision: 4, status: 'failed' }
    await act(async () => { await client.invalidateQueries({ queryKey: key }) })
    await wait()
    expect(disabled()).toBe(false)
  })

  it('is not offered when the release shows no newer revision', async () => {
    release = { revision: 3, status: 'failed' }
    const { disabled } = await fail(screenTimeout, { revision: 3, status: 'failed' })
    expect(disabled()).toBe(true)
  })
})
