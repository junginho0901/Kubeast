import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { addDashboardsStrings } from '../../strings'
import GuidedView from './GuidedView'
import { PLAYBOOK_STEPS } from './playbooks'
import { routeAnswerOf } from './routeCheck'
import { emptyRun, press, type Run } from './run'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const wire = {
  services: ['api'], httproutes: ['shop'], ingresses: [], reads: 7, truncated: false,
  findings: [
    { code: 'httproute.no-hostnames', severity: 'problem', kind: 'HTTPRoute', name: 'shop', detail: '' },
    { code: 'gateway.not-programmed', severity: 'problem', kind: 'Gateway', name: 'edge', detail: 'AddressNotAssigned' },
    { code: 'gateway.other-namespace', severity: 'note', kind: 'Gateway', name: 'elsewhere', detail: 'infra' },
  ],
}

function draw(answer: ReturnType<typeof routeAnswerOf>, lng = 'en') {
  void i18n.changeLanguage(lng)
  const steps = PLAYBOOK_STEPS.errors
  const run: Run = { done: ['first', 'rates', 'restarts', 'routes'], answers: { routes: answer }, presses: 4, modelCalls: 0 }
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(GuidedView, {
    playbook: 'errors', steps, run, busy: false, failure: '', first: null, onPlaybook: vi.fn(), onPress: vi.fn(),
  })))
}

describe('the route step\'s card', () => {
  it('says the counts, each problem in red and each note in amber, and how many reads it took', () => {
    const html = draw(routeAnswerOf(wire))
    expect(html).toContain('guided-routes-summary')
    expect(html).toContain('1 Services, 1 HTTPRoutes, 0 Ingresses')
    expect(html).toContain('HTTPRoute shop lists no hostnames')
    expect(html).toContain('Gateway edge is not programmed (AddressNotAssigned).')
    expect(html).toMatch(/data-severity="problem"[^>]*class="text-xs text-fg-critical-contrast"/)
    expect(html).toMatch(/data-severity="note"[^>]*class="text-xs text-fg-warning-contrast"/)
    expect(html).toContain('7 reads of the cluster, as you')
    expect(html).not.toContain('guided-routes-clear')
    expect(html).not.toContain('guided-say')
  })

  it('says it in Korean with the object names left in English', () => {
    const html = draw(routeAnswerOf(wire), 'ko')
    expect(html).toContain('HTTPRoute shop에 hostnames가 없어서')
    expect(html).toContain('Routes: 이 워크로드에 닿는')
  })

  it('says nothing is wrong, or that no route reaches the workload, rather than an empty list', () => {
    const clear = draw(routeAnswerOf({ services: ['api'], httproutes: ['shop'], ingresses: [], findings: [], reads: 5 }))
    expect(clear).toContain('guided-routes-clear')
    expect(clear).toContain('Nothing wrong was found')
    expect(clear).not.toContain('guided-routes-findings')
    const none = draw(routeAnswerOf({ services: [], httproutes: [], ingresses: [], findings: [], reads: 3 }))
    expect(none).toContain('No HTTPRoute or Ingress sends traffic')
  })

  it('shows a code it has no words for as the code, and drops a finding with none', () => {
    const html = draw(routeAnswerOf({ findings: [{ code: 'x.y', severity: 'weird', name: 'a' }, { severity: 'problem' }] }))
    expect(html).toContain('>x.y<')
    expect(html).toContain('data-severity="note"')
    expect(html.match(/data-code="/g)).toHaveLength(1)
  })

  it('has words, in both languages, for every code the server\'s check can write', () => {
    const source = readFileSync(resolve(process.cwd(), '../services/k8s-service-go/internal/routecheck/routecheck.go'), 'utf8')
    const service = readFileSync(resolve(process.cwd(), '../services/k8s-service-go/internal/k8s/route_check.go'), 'utf8')
    const codes = new Set<string>()
    for (const m of (source + service).matchAll(/(?:problem|note)\("([a-z-]+\.[a-z-]+)"|Code:\s*"([a-z-]+\.[a-z-]+)"/g)) codes.add(m[1] ?? m[2])
    expect(codes.size).toBeGreaterThanOrEqual(25)
    for (const lng of ['en', 'ko']) {
      for (const code of codes) expect(i18n.exists(`dashboards.guided.routes.code.${code}`, { lng }), `${lng} ${code}`).toBe(true)
    }
  })
})

describe('the route step is one read', () => {
  it('asks once for its press, adds no model call and leaves the other steps unasked', async () => {
    const asked: string[] = []
    const steps = PLAYBOOK_STEPS.errors
    let run = emptyRun
    for (const s of steps.slice(0, 2)) run = (await press(steps, run, s.id, async () => routeAnswerOf({}))).run
    asked.length = 0
    const result = await press(steps, run, 'routes', async (step) => { asked.push(step.id); return routeAnswerOf(wire) })
    expect(asked).toEqual(['routes'])
    expect(result.run.answers.routes.routes?.findings).toHaveLength(3)
    expect(result.run.answers.routes.modelCalls).toBe(0)
    expect(result.run.modelCalls).toBe(0)
  })
})
