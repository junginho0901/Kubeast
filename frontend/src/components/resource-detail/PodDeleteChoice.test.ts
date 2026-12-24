import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'
import { PodDeleteChoice } from './PodDeleteChoice'
import type { PdbBlock, PodRemovalMode } from './podRemoval'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', fallbackLng: 'en', resources: { en: { translation: {} } }, interpolation: { escapeValue: false } })
})

type Over = Partial<{ mode: PodRemovalMode; terminating: boolean; noController: boolean | null; ownerCheckFailed: boolean; evictRefusal: string | null; pdb: PdbBlock | null }>
const draw = (o: Over = {}) => renderToStaticMarkup(createElement(I18nextProvider, { i18n },
  createElement(PodDeleteChoice, {
    namespace: 'shop', mode: 'delete', onMode: () => {}, terminating: false, noController: false, evictRefusal: null, pdb: null, onRetry: () => {}, busy: false, ...o,
  })))
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ')

describe('the pod removal choice', () => {
  it('a running pod is deleted or evicted, and has no Force delete', () => {
    const html = draw()
    expect(html).toContain('data-testid="pod-mode-delete"')
    expect(html).toContain('data-testid="pod-mode-evict"')
    expect(html).not.toContain('pod-mode-force')
    expect(text(html)).not.toContain('The API server forgets this pod at once')
  })

  it('a pod stuck Terminating is deleted or force deleted, and the force warning is always shown with it', () => {
    const html = draw({ terminating: true, mode: 'force' })
    expect(html).toContain('data-testid="pod-mode-force"')
    expect(html).not.toContain('pod-mode-evict')
    expect(text(html)).toContain('The API server forgets this pod at once. Its containers may still be running on the node, and a StatefulSet can then have two pods with the same name.')
  })

  it('a pod no controller owns is said so before the choice, for Delete and for Evict', () => {
    for (const mode of ['delete', 'evict'] as const) {
      const html = draw({ noController: true, mode })
      expect(text(html)).toContain('Nothing will create this pod again.')
      expect(html.indexOf('pod-no-controller')).toBeLessThan(html.indexOf('pod-mode-delete'))
    }
    expect(text(draw({ noController: false }))).not.toContain('Nothing will create')
    expect(text(draw({ noController: null }))).not.toContain('Nothing will create')
  })

  it('an owner read that failed says so instead of passing as owned', () => {
    expect(text(draw({ noController: null, ownerCheckFailed: true }))).toContain('Could not read whether anything creates this pod again.')
  })

  it('a budget that refuses stays in the window with its reason, its budget and Try again', () => {
    const html = draw({ mode: 'evict', pdb: { message: 'The disruption budget web-pdb needs 2 healthy pods and has 2 currently', pdb: 'web-pdb' } })
    const shown = text(html)
    expect(shown).toContain('Not evicted: a PodDisruptionBudget does not allow it now.')
    expect(shown).toContain('The disruption budget web-pdb needs 2 healthy pods and has 2 currently')
    expect(shown).toContain('web-pdb')
    expect(html).toContain('data-testid="pod-evict-retry"')
    expect(shown).not.toContain('Delete does not check PodDisruptionBudgets.')
  })

  it('choosing Delete after a refusal says Delete does not check budgets, and the refusal box goes', () => {
    const html = draw({ mode: 'delete', pdb: { message: 'x', pdb: null } })
    expect(text(html)).toContain('Delete does not check PodDisruptionBudgets.')
    expect(html).not.toContain('pod-pdb-blocked')
  })

  it('an Evict the caller may not make is shut with the cluster\'s words, Delete stays open', () => {
    const html = draw({ evictRefusal: 'pods "web-1" is forbidden: cannot create resource "pods/eviction"' })
    expect(text(html)).toContain('Evict is not available: pods "web-1" is forbidden: cannot create resource "pods/eviction"')
    expect(html.match(/<input[^>]*data-testid="pod-mode-evict"[^>]*>/)?.[0]).toContain('disabled')
    expect(html.match(/<input[^>]*data-testid="pod-mode-delete"[^>]*>/)?.[0]).not.toContain('disabled')
  })
})
