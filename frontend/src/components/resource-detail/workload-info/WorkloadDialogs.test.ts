import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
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

describe('the rollback window', () => {
  it('with the diff on: capped to the screen, the middle scrolls, the buttons sit outside it', () => {
    features.on = true
    const out = render()
    expect(out).toMatch(/data-testid="rollback-dialog"/)
    expect(out).toMatch(/class="[^"]*max-h-\[90vh\][^"]*flex flex-col[^"]*" data-testid="rollback-dialog"/)
    const body = /<div class="[^"]*overflow-y-auto[^"]*" data-testid="rollback-body">([\s\S]*?)<\/div>(?:<p[^>]*data-testid="rollback-error"[\s\S]*?<\/p>)?<div class="[^"]*shrink-0[^"]*">([\s\S]*)$/.exec(out)
    expect(body, 'the scrolling body then the fixed button row').not.toBeNull()
    expect(body![1]).toContain('Revision')
    expect(body![2]).toContain('workload-rollback-confirm')
    expect(body![1]).not.toContain('workload-rollback-confirm')
    // a refused rollback says so outside the scrolling body, above the buttons: it cannot sit below the screen's edge
    expect(body![1]).not.toContain('rollback-error')
    expect(out.indexOf('rollback-error')).toBeGreaterThan(out.indexOf('data-testid="rollback-body"'))
    expect(out.indexOf('rollback-error')).toBeLessThan(out.indexOf('workload-rollback-confirm'))
  })
  it('with the diff off: the same window as before, no height cap', () => {
    features.on = false
    const out = render()
    expect(out).not.toContain('max-h-[90vh]')
    expect(out).not.toContain('overflow-y-auto')
  })
})
