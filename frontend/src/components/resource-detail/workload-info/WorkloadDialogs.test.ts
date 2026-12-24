import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'

// The rollback window holds a revision list and a diff that can be taller than the screen: with the diff on, the window
// is capped to the screen and only its middle scrolls, so the buttons stay in view.
const features = vi.hoisted(() => ({ on: false }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { timelineDiff: { enabled: features.on } } }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ModalOverlay', () => ({ ModalOverlay: ({ children }: any) => children }))
vi.mock('./RevisionDiffPanel', () => ({ default: () => null }))
import WorkloadDialogs from './WorkloadDialogs'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const render = () =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(WorkloadDialogs, {
    target: 'Deployment ns/web', workload: { namespace: 'ns', name: 'web', kind: 'Deployment' }, triggerToast: null, dismissToast: () => {},
    triggerDialogOpen: false, setTriggerDialogOpen: () => {}, triggerMut: { isPending: false, mutate: () => {} },
    rollbackDialogOpen: true, setRollbackDialogOpen: () => {}, rollbackMut: { isPending: false, mutate: () => {}, error: new Error('409 conflict') },
    revisions: [{ revision: 5, is_current: true }, { revision: 4 }], selectedRevision: 4, setSelectedRevision: () => {},
  } as any)))

// what a div holds, from just past its opening tag to the closing tag that matches it
function innerOf(out: string, from: number) {
  let depth = 1
  for (const tag of out.slice(from).matchAll(/<(\/?)div\b[^>]*>/g)) {
    depth += tag[1] ? -1 : 1
    if (depth === 0) return out.slice(from, from + tag.index)
  }
  return out.slice(from)
}

describe('the rollback window', () => {
  const windowOf = (out: string) => /<div role="dialog"[^>]*data-testid="rollback-dialog"[^>]*>/.exec(out)?.[0] ?? ''
  it('with the diff on: capped to the screen, the middle scrolls, the buttons sit outside it', () => {
    features.on = true
    const out = render()
    expect(windowOf(out)).toMatch(/class="[^"]*max-h-\[calc\(100vh-2rem\)\] flex flex-col[^"]*"/)
    const box = /<div class="[^"]*overflow-y-auto[^"]*" data-testid="rollback-body">/.exec(out)
    expect(box, 'the scrolling body').not.toBeNull()
    const inner = innerOf(out, box!.index + box![0].length)
    const footer = out.split('<div class="dialog-footer">')[1]
    expect(inner).toContain('Revision')
    expect(footer).toContain('workload-rollback-confirm')
    expect(inner).not.toContain('workload-rollback-confirm')
    // a refused rollback says so outside the scrolling body, above the buttons: it cannot sit below the screen's edge
    expect(inner).not.toContain('rollback-error')
    expect(out.indexOf('rollback-error')).toBeGreaterThan(out.indexOf('data-testid="rollback-body"'))
    expect(out.indexOf('rollback-error')).toBeLessThan(out.indexOf('workload-rollback-confirm'))
  })
  it('with the diff off: the smaller window, and the middle does not scroll on its own', () => {
    features.on = false
    const out = render()
    expect(windowOf(out)).toContain('data-size="smd"')
    expect(out).not.toContain('overflow-y-auto')
  })
})
