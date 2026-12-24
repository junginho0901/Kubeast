import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import type { Panel } from '../../model'
import type { PanelResult } from '../../panels/common'
import { addDashboardsStrings } from '../../strings'
import Suggestions from './Suggestions'

// The small pictures of the suggested kinds are pictures only: no button of their own (a legend, a sort header), no
// Tab stop, nothing read out. The card is one button.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const frame = (n: number) => ({ name: `s${n}`, labels: { pod: `p${n}` }, times: [0, 1, 2], values: [1, 2, 3] }) as unknown as PanelResult['frames'][number]
const result = (series: number): PanelResult => ({ frames: Array.from({ length: series }, (_, i) => frame(i)), moreSeries: 0, logs: [], logsTruncated: false })
const panel: Panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }

const drawAll = (series: number) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Suggestions, { panel, result: result(series), fromMs: 0, toMs: 3, kind: 'timeseries', onPick: () => {} })))

// the suggestions alone: the gallery of every kind below them (kindList.test.ts) has cards of its own
const draw = (series: number) => drawAll(series).split('data-testid="kind-gallery"')[0]

// the markup with each inert picture cut out (the tag counting of nested divs)
function outsidePictures(html: string): { outside: string; pictures: string[] } {
  const pictures: string[] = []
  let outside = ''
  let i = 0
  while (i < html.length) {
    const at = html.indexOf('<div inert', i)
    if (at < 0) { outside += html.slice(i); break }
    outside += html.slice(i, at)
    let depth = 0
    let j = at
    const tag = /<(\/?)div\b/g
    tag.lastIndex = at
    for (let m = tag.exec(html); m; m = tag.exec(html)) {
      depth += m[1] ? -1 : 1
      if (depth === 0) { j = html.indexOf('>', m.index) + 1; break }
    }
    pictures.push(html.slice(at, j))
    i = j
  }
  return { outside, pictures }
}

describe('the suggestions', () => {
  it.each([3, 20])('draw each candidate as an inert picture beside one button, for %i series', (series) => {
    const html = draw(series)
    const { outside, pictures } = outsidePictures(html)
    expect(pictures.length).toBeGreaterThanOrEqual(2)
    // the only buttons and Tab stops outside the pictures are the cards' own
    expect(outside.match(/<button/g)).toHaveLength(pictures.length)
    expect(outside).not.toContain('tabindex')
    // and no button within a button
    for (const m of html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)) expect(m[1]).not.toContain('<button')
  })

  it('draws a list of series as a legend inside the picture, which is cut out and inert', () => {
    const { pictures } = outsidePictures(draw(20))
    expect(pictures.some((p) => p.includes('<button') || p.includes('tabindex="0"'))).toBe(true)
  })

  it('shares its screen with the gallery of kinds: the six most used first, one pick for both', () => {
    const html = drawAll(3)
    expect(html).toContain('data-testid="kind-gallery"')
    expect(html).toContain('data-testid="gallery-common-timeseries"')
    expect(html.indexOf('data-testid="suggestions"')).toBeLessThan(html.indexOf('data-testid="kind-gallery"'))
  })
})
