import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { addDashboardsStrings } from '../../strings'
import GuidedView from './GuidedView'
import { PLAYBOOK_STEPS, visibleSteps, type Playbook } from './playbooks'
import { emptyRun, type Run, type StepAnswer } from './run'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const all = () => true
const answer: StepAnswer = {
  say: 'The 95th percentile doubled.', noData: false, invalid: false, reads: 3, notes: [], modelCalls: 1,
  rows: [{ ref_id: 'B', what: 'latency, 95th percentile', series_total: 1, series: [{ series: '(no labels)', last: 1.2, min: 0.4, max: 1.3, trend: 'up' }] }],
}

function draw(playbook: Playbook | null, run: Run, steps = playbook ? visibleSteps(playbook, all) : [], extra: { busy?: boolean; failure?: string; lng?: string } = {}) {
  void i18n.changeLanguage(extra.lng ?? 'en')
  const onPress = vi.fn()
  const onPlaybook = vi.fn()
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(GuidedView, {
    playbook, steps, run, busy: extra.busy ?? false, failure: extra.failure ?? '', first: createElement('div', { 'data-testid': 'first-body' }, 'first body'), onPlaybook, onPress,
  })))
  return { html, onPress, onPlaybook }
}

describe('what the guided checks draw', () => {
  it('shows the four symptoms and no step until one is chosen, with nothing pressed', () => {
    const { html, onPress } = draw(null, emptyRun)
    for (const p of ['latency', 'errors', 'saturation', 'workload']) expect(html).toContain(`guided-symptom-${p}`)
    expect(html).not.toContain('guided-steps')
    expect(html).not.toContain('guided-press')
    expect(onPress).not.toHaveBeenCalled()
  })

  it('offers one button, for the next step only', () => {
    const fresh = draw('latency', emptyRun).html
    expect(fresh.match(/data-testid="guided-press"/g)).toHaveLength(1)
    expect(fresh).toContain('data-testid="guided-step-first"')
    // the first step's reads belong to its body, which is drawn only once the person pressed it
    expect(fresh).not.toContain('first body')
    const afterFirst = draw('latency', { ...emptyRun, done: ['first'], presses: 1 }).html
    expect(afterFirst.match(/data-testid="guided-press"/g)).toHaveLength(1)
    expect(afterFirst).toContain('first body')
    const finished = draw('latency', { done: PLAYBOOK_STEPS.latency.map((s) => s.id), answers: { percentiles: answer, pressure: answer }, presses: 3, modelCalls: 2 }).html
    expect(finished).not.toContain('guided-press')
  })

  it('draws a step only for the person who may see it', () => {
    const steps = visibleSteps('latency', (k) => k === 'resource.pod.read')
    const { html } = draw('latency', emptyRun, steps)
    expect(html).toContain('guided-step-first')
    expect(html).not.toContain('guided-step-percentiles')
  })

  it('shows the model\'s words and the server\'s numbers of a done step, and for no data neither a sentence nor a guess', () => {
    const done = draw('latency', { done: ['first', 'percentiles'], answers: { percentiles: answer }, presses: 2, modelCalls: 1 }).html
    expect(done).toContain('The 95th percentile doubled.')
    expect(done).toContain('latency, 95th percentile')
    expect(done).toContain('1.2 (0.4~1.3, rising)')
    expect(done).toContain('3 queries read')
    const nodata = draw('latency', { done: ['first', 'percentiles'], answers: { percentiles: { ...answer, noData: true, say: '', rows: [] } }, presses: 2, modelCalls: 0 }).html
    expect(nodata).toContain('guided-nodata')
    expect(nodata).not.toContain('guided-say')
    expect(nodata).not.toContain('guided-numbers')
  })

  it('says it in Korean too, with a failure shown as it came', () => {
    const { html } = draw('errors', emptyRun, undefined, { lng: 'ko', failure: 'permission required: ai.tool.dashboards_guided' })
    expect(html).toContain('단계별 점검')
    expect(html).toContain('다음 단계 실행')
    expect(html).toContain('permission required')
  })

  it('has no word that sends the person to connect a source', () => {
    const catalog = JSON.stringify((i18n.getResourceBundle('en', 'translation') as { dashboards: { guided: unknown } }).dashboards.guided)
    expect(catalog).not.toMatch(/connect|install|add a (data )?source/i)
  })
})
