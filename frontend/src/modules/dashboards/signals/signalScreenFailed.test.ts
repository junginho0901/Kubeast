import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from './../locales/en.json'

// A signal screen whose source answer has not come in draws nothing; one whose read failed says why, and the floating chat
// is told the same.

const seen = vi.hoisted(() => ({ layers: [] as unknown[], sources: {} as Record<string, unknown> }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { seen.layers.push(input ?? null) } }))
vi.mock('@/hooks/useObsSources', () => ({ useObsSources: () => seen.sources }))
vi.mock('../strings', () => ({}))
vi.mock('../drilldown/Drilldown', () => ({ default: () => null }))
vi.mock('../profiles/ProfilesView', () => ({ default: () => null }))
vi.mock('../explore/ExplorePage', () => ({ default: () => null }))

import SignalScreen from './SignalScreen'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { dashboards: (en as { dashboards: unknown }).dashboards } } }, interpolation: { escapeValue: false } })
})

const sources = (extra: Record<string, unknown>) => ({
  profiles: { state: 'unknown' }, metrics: { state: 'unknown' }, logs: { state: 'unknown' }, traces: { state: 'unknown' }, ...extra,
})
const draw = (screen: 'metrics' | 'logs' | 'traces' | 'profiles') => {
  seen.layers.length = 0
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(SignalScreen, { screen })))
}

describe('a signal screen whose sources are not known', () => {
  it('draws nothing and tells nothing while the answer has not come in', () => {
    seen.sources = sources({})
    expect(draw('metrics')).toBe('')
    expect(seen.layers.every((l) => l === null)).toBe(true)
  })
  it('says why when the read failed, and tells the chat the same', () => {
    seen.sources = sources({ readError: Object.assign(new Error('x'), { response: { status: 502, data: { detail: 'status read down' } } }) })
    const html = draw('metrics')
    expect(html).toContain('data-testid="signal-sources-failed"')
    expect(html).toContain('status read down')
    expect(seen.layers.at(-1)).toMatchObject({ data: { screen: 'metrics', state: 'sources_failed', sources_failed: { status: 502, reason: 'status read down' } } })
  })
})

describe('a signal screen of a person who may not read pod logs', () => {
  const held = (state: string, readable: boolean) => ({ profiles: { state: 'off' }, metrics: { state: 'off' }, traces: { state: 'off' }, logs: { state, readable } })
  it('says the right is missing, not that the cluster has no store', () => {
    seen.sources = sources(held('on', false))
    const html = draw('logs')
    expect(html).toContain('You do not have permission to read logs on this cluster (it needs resource.pod.read).')
    expect(html).not.toContain('has no logs')
    expect(seen.layers.at(-1)).toMatchObject({ data: { screen: 'logs', state: 'no_permission' } })
  })
  it('keeps the no-store line where there is no store', () => {
    seen.sources = sources(held('off', false))
    expect(draw('logs')).toContain('This cluster has no logs to read here.')
    expect(seen.layers.at(-1)).toMatchObject({ data: { screen: 'logs', state: 'no_source' } })
  })
})

describe('a signal screen of a cluster whose list of stores was not read', () => {
  it('says so, and tells the chat the same, never that there is nothing to read', () => {
    for (const screen of ['logs', 'traces', 'profiles'] as const) {
      seen.sources = sources({ [screen]: { state: 'unknown', unread: true } })
      const html = draw(screen)
      expect(html).toContain('Which stores this cluster has could not be read.')
      expect(seen.layers.at(-1)).toMatchObject({ data: { screen, state: 'sources_failed' } })
    }
  })
})
