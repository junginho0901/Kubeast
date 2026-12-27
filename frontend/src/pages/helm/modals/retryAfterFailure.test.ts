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

const failedWrite = async (w: (typeof windows)[number], err: unknown, after: { revision: number; status: string }) => {
  const mounted = await mount(w.el())
  w.write.mockImplementationOnce(async () => { release = after; throw err })
  await click(byTestId(mounted.box, w.button)!)
  return mounted
}
// what the window offers: the write itself, or first a new preview (the values window, whose preview is of the old revision)
const offered = (box: FakeNode, button: string) => {
  const again = byTestId(box, 'helm-upgrade-preview-again')
  if (again) return 'preview again'
  return propsOf(byTestId(box, button)!).disabled ? 'nothing' : 'apply'
}

describe.each(windows)('$name after a write that ran out of time', (w) => {
  const next = w.button === 'helm-upgrade-confirm' ? 'preview again' : 'apply'

  it('is offered again once the release is read as ended failed', async () => {
    const { box } = await failedWrite(w, hookTimeout, { revision: 4, status: 'failed' })
    expect(offered(box, w.button)).toBe(next)
  })

  it.each([['the hook limit', hookTimeout], ['the screen limit', screenTimeout]])('is not offered while the release is pending (%s), and is once it failed', async (_, err) => {
    const { box, client } = await failedWrite(w, err, { revision: 4, status: 'pending-upgrade' })
    expect(offered(box, w.button)).toBe('nothing')
    release = { revision: 4, status: 'failed' }
    await act(async () => { await client.invalidateQueries({ queryKey: key }) })
    await wait()
    expect(offered(box, w.button)).toBe(next)
  })

  it('is not offered when the release shows no newer revision', async () => {
    release = { revision: 3, status: 'failed' }
    const { box } = await failedWrite(w, screenTimeout, { revision: 3, status: 'failed' })
    expect(offered(box, w.button)).toBe('nothing')
  })
})

describe('the values change window after its write ended failed', () => {
  const upgrade = windows[0]
  const sent = () => helm.upgradeValues.mock.calls.map((c) => c[2])

  it('previews the same values again and sends them onto the new revision', async () => {
    const { box } = await failedWrite(upgrade, hookTimeout, { revision: 4, status: 'failed' })
    helm.upgradeValues.mockResolvedValueOnce({ dryRun: true, fromRevision: 4, chartVersion: '1', diff: '-a' })
    await click(byTestId(box, 'helm-upgrade-preview-again')!)
    expect(sent().at(-1)).toEqual({ values: 'x', dryRun: true })
    expect(offered(box, upgrade.button)).toBe('apply')
    expect(box.textContent).not.toContain('helmReleaseDetail.upgrade.previewAgainNote')
    helm.upgradeValues.mockImplementationOnce(async () => { release = { revision: 5, status: 'pending-upgrade' }; throw screenTimeout })
    await click(byTestId(box, upgrade.button)!)
    expect(sent().at(-1)).toMatchObject({ values: 'x', dryRun: false, fromRevision: 4 })
    expect(offered(box, upgrade.button)).toBe('nothing')
  })

  it('keeps the new preview button when that preview fails', async () => {
    const { box } = await failedWrite(upgrade, hookTimeout, { revision: 4, status: 'failed' })
    helm.upgradeValues.mockRejectedValueOnce({ response: { data: { detail: 'preview refused' } } })
    await click(byTestId(box, 'helm-upgrade-preview-again')!)
    expect(box.textContent).toContain('preview refused')
    expect(offered(box, upgrade.button)).toBe('preview again')
  })
})
