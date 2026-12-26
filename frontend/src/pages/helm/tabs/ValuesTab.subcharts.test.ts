import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { byTestId, propsOf, walk, type FakeNode } from '@/testing/fakeDom'
import ValuesTab from './ValuesTab'

await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())
const upgradeValues = vi.hoisted(() => vi.fn())
vi.mock('@/services/api', () => ({ api: { helm: { upgradeValues, getSection: () => Promise.resolve({ content: 'v: one\n' }) } } }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/components/monaco/CodeEditor', () => ({ default: (p: any) => createElement('textarea', { 'data-testid': 'editor', onClick: () => p.onChange?.('v: two\n') }) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: any) => (o?.names ? `${key} ${o.names}` : key) }) }))

const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 5)) })
async function mount(el: ReactNode) {
  const box = (document as unknown as { container: () => FakeNode }).container()
  const root = createRoot(box as unknown as HTMLElement)
  await act(async () => { root.render(createElement(QueryClientProvider, { client: new QueryClient() }, el)) })
  await wait()
  return box
}
const click = async (n: FakeNode) => { await act(async () => { propsOf(n).onClick({ preventDefault() {}, stopPropagation() {} }) }); await wait() }
const button = (box: FakeNode, text: string) => walk(box).find((n) => n.nodeName.toLowerCase() === 'button' && n.textContent.includes(text))!
const edit = async (subcharts?: string[]) => {
  const box = await mount(createElement(ValuesTab, { namespace: 'a', name: 'b', subcharts }))
  await click(button(box, 'upgrade.edit'))
  await click(byTestId(box, 'editor')!)
  return box
}
beforeEach(() => { upgradeValues.mockReset() })

describe('a release with subcharts', () => {
  it('is told as the edit starts, and Preview stays off after an edit', async () => {
    const box = await edit(['redis', 'pg'])
    expect(propsOf(byTestId(box, 'helm-upgrade')!).disabled).toBe(true)
    expect(byTestId(box, 'helm-values-subcharts')!.textContent).toContain('redis, pg')
    expect(upgradeValues).not.toHaveBeenCalled()
  })

  it('is not what a release without them is told', async () => {
    const box = await edit()
    expect(propsOf(byTestId(box, 'helm-upgrade')!).disabled).toBe(false)
    expect(byTestId(box, 'helm-values-subcharts')).toBeUndefined()
  })
})
