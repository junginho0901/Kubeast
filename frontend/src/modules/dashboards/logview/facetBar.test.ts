import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The pinned list of the facets: a pinned `error` or `other` is the group the volume counts, apart from the level chip of
// the same word, both in what it says and in what it shows as pressed.

await vi.hoisted(async () => (await import('../panels/fakeDom')).installFakeDom())

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { byTestId, propsOf, type FakeNode } from '../panels/fakeDom'
import { Facets, type PinsView } from './FacetBar'
import type { Facet, Pick } from './facets'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

const pins: PinsView = { values: [{ field: 'level', value: 'error', count: 12, kind: 'shared' }], labels: [], failure: '', loading: false, canWrite: false, onWrite: async () => ({ ok: true }) as never, isPinned: () => null }

async function show(picks: Pick[], onPick: (p: Pick) => void = () => undefined, facets: Facet[] = [], shown: PinsView = pins, find = 'logs-pinned-keep'): Promise<FakeNode> {
  const container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  await act(async () => { root!.render(createElement(I18nextProvider, { i18n }, createElement(Facets, { facets, picks, onPick, onClear: () => undefined, pins: shown }))) })
  return byTestId(container, find) as FakeNode
}

describe('a pinned level value', () => {
  it('says it is the group, and picks the group', async () => {
    const onPick = vi.fn()
    const keep = await show([], onPick)
    expect(keep.textContent).toContain('error + critical')
    await act(async () => { propsOf(keep).onClick({}) })
    expect(onPick).toHaveBeenCalledWith({ field: 'level', value: 'error', mode: 'include', group: true })
  })

  it('is not pressed by the error chip\'s pick', async () => {
    const keep = await show([{ field: 'level', value: 'error', mode: 'include' }])
    expect(keep.attributes['aria-pressed']).toBe('false')
  })

  it('leaves the filter\'s error unpressed while the pinned group is the pick', async () => {
    const facets: Facet[] = [{ field: 'level', values: [{ value: 'error', count: 10 }], more: 0 }]
    const keep = await show([{ field: 'level', value: 'error', mode: 'include', group: true }], undefined, facets, pins, 'logs-facet-keep')
    expect(keep.attributes['aria-pressed']).toBe('false')
  })

  it('names a pinned other as every line that is no error or warn', async () => {
    const other: PinsView = { ...pins, values: [{ field: 'level', value: 'other', count: 3, kind: 'shared' }] }
    const keep = await show([], undefined, [], other)
    expect(keep.textContent).toContain('not error or warn')
  })
})
