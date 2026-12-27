import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { byTestId, propsOf, type FakeNode } from '@/testing/fakeDom'
import UpgradePreviewModal from './UpgradePreviewModal'

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())
const upgradeValues = vi.hoisted(() => vi.fn())
vi.mock('@/services/api', () => ({ api: { helm: { upgradeValues } } }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => createElement('div', null, children, footer) }))
vi.mock('@/components/ui/Checkbox', () => ({ Checkbox: (p: any) => createElement('input', { 'data-testid': 'confirm', onClick: () => p.onCheckedChange(!p.checked) }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('./DiffView', () => ({ default: () => null }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 5)) })
async function mount(el: ReactNode) {
  const box = (document as unknown as { container: () => FakeNode }).container()
  const root = createRoot(box as unknown as HTMLElement)
  await act(async () => { root.render(createElement(QueryClientProvider, { client: new QueryClient() }, el)) })
  await wait()
  return box
}
const click = async (n: FakeNode) => { await act(async () => { propsOf(n).onClick({ preventDefault() {}, stopPropagation() {} }) }); await wait() }
beforeEach(() => { upgradeValues.mockReset() })

const modal = () => mount(createElement(UpgradePreviewModal, { namespace: 'a', name: 'b', values: 'x', preview: { dryRun: true, fromRevision: 3, chartVersion: '1', diff: '-a' }, onClose: () => {}, onApplied: () => {} }))
describe('a save from the preview', () => {
  it('a 409 the preview did not foresee lists the resources and is sent again only with the confirm', async () => {
    upgradeValues.mockRejectedValue({ response: { status: 409, data: { code: 'removes_resources', detail: 'd', removes: [{ kind: 'Secret', namespace: 'a', name: 'gen' }] } } })
    const box = await modal()
    const apply = () => byTestId(box, 'helm-upgrade-confirm')!
    await click(apply())
    expect(byTestId(box, 'helm-upgrade-removes')!.textContent).toContain('Secret a/gen')
    expect(propsOf(apply()).disabled).toBe(true)
    await click(byTestId(box, 'confirm')!)
    expect(propsOf(apply()).disabled).toBe(false)
    await click(apply())
    expect(upgradeValues.mock.calls[1][2]).toMatchObject({ confirmRemoved: [{ kind: 'Secret', namespace: 'a', name: 'gen' }], dryRun: false, fromRevision: 3 })
  })
  it('the screen that stopped waiting does not send again', async () => {
    upgradeValues.mockRejectedValue({ code: 'ECONNABORTED', message: 'timeout of 55000ms exceeded' })
    const box = await modal()
    await click(byTestId(box, 'helm-upgrade-confirm')!)
    expect(propsOf(byTestId(box, 'helm-upgrade-confirm')!).disabled).toBe(true)
    expect(box.textContent).toContain('stillRunning.history')
  })
  it('a proxy that stopped waiting (504 with a page of its own) does not send again either', async () => {
    upgradeValues.mockRejectedValue({ message: 'Request failed with status code 504', response: { status: 504, data: '<html>504 Gateway Time-out</html>' } })
    const box = await modal()
    await click(byTestId(box, 'helm-upgrade-confirm')!)
    expect(box.textContent).toContain('stillRunning.history')
    expect(propsOf(byTestId(box, 'helm-upgrade-confirm')!).disabled).toBe(true)
  })
})
