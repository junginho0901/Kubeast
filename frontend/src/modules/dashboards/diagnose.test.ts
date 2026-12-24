import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/services/api/client', () => ({ client: { get } }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import { diagnose, jobsOf, type Target } from './diagnose'
import WhyEmpty from './WhyEmpty'

const up = (job: string, instance = 'a:1'): Target => ({ job, instance, health: 'up' })
const down = (job: string, instance: string, last_error: string): Target => ({ job, instance, health: 'down', last_error })

describe('why a panel is empty', () => {
  it('reads the jobs the queries select', () => {
    expect(jobsOf(['up{job="node"}', 'rate(x{job=~"a|b", ns="y"}[5m])', 'sum(m)'])).toEqual(['node', 'a', 'b'])
  })

  it('names the down target of the panel\'s job with its last scrape error (up = 0)', () => {
    const v = diagnose([up('node'), down('app', 'app:9100', 'connection refused'), down('other', 'o:1', 'x')], ['rate(m{job="app"}[1m])'])
    expect(v).toEqual({ kind: 'down', targets: [down('app', 'app:9100', 'connection refused')], more: 0 })
  })

  it('says every target is up when they are, and no target when the job has none', () => {
    expect(diagnose([up('app')], ['m{job="app"}'])).toEqual({ kind: 'allUp', jobs: ['app'] })
    expect(diagnose([up('app')], ['m{job="gone"}'])).toEqual({ kind: 'jobMissing', jobs: ['gone'] })
    expect(diagnose([], ['m'])).toEqual({ kind: 'noTargets' })
  })

  it('lists five down targets and counts the rest; a query with no job looks at every target', () => {
    const many = Array.from({ length: 8 }, (_, i) => down('j', `h${i}:1`, 'timeout'))
    const v = diagnose(many, ['m'])
    expect(v.kind === 'down' && v.targets.length).toBe(5)
    expect(v.kind === 'down' && v.more).toBe(3)
  })

  it('reads nothing until the button is pressed', async () => {
    const i18n = i18next.createInstance()
    await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
    addDashboardsStrings(i18n)
    const qc = new QueryClient()
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(WhyEmpty, { cluster: 'c', exprs: ['up'] }))))
    expect(html).toContain('data-testid="why-empty-ask"')
    expect(get).not.toHaveBeenCalled()
  })
})

beforeAll(() => { get.mockReset() })
