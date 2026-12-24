import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '../locales/ko.json'
import dashEn from '../locales/en.json'
import { addDashboardsStrings } from '../strings'
import FlameView from './FlameView'
import { diffTrees, treeOfRender } from './model'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const names = ['total', 'main.a', 'main.b']
const a = treeOfRender({ names, levels: [[0, 100, 0, 0], [0, 60, 60, 1, 0, 40, 40, 2]] })!
const b = treeOfRender({ names, levels: [[0, 100, 0, 0], [0, 30, 30, 1, 0, 70, 70, 2]] })!
const draw = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(FlameView, { tree: a, search: '', valueMode: 'total', ...props } as never)))
const count = (html: string, s: string) => html.split(s).length - 1

describe('FlameView', () => {
  it('draws a rectangle for the root and each frame, with its text', () => {
    const html = draw({})
    expect(count(html, 'data-testid="profile-flame-rect"')).toBe(3)
    expect(html).toContain('main.a: total 60 (60.0%), self 60')
  })
  it('marks a search hit', () => {
    expect(count(draw({ search: 'main.b' }), 'data-hit="true"')).toBe(1)
  })
  it('draws the colour legend with a comparison only, in words and with the scale', () => {
    expect(draw({})).not.toContain('profile-diff-legend')
    const d = diffTrees(a, b)
    const html = draw({ tree: d.tree, diff: d })
    expect(html).toContain('data-testid="profile-diff-legend"')
    expect(html).toContain('More in the second range')
    expect(html).toContain('Less in the second range')
    expect(html).toContain('About the same')
    expect(html).toContain(`Darkest = the top quarter of the changes shown, up to ${(d.max * 100).toFixed(2)} points`)
  })
  it('says the change in text for a diff, not by colour alone', () => {
    const d = diffTrees(a, b)
    const html = draw({ tree: d.tree, diff: d })
    expect(html).toContain('main.b: 40.0% in the first range, 70.0% in the second, change +30.00 points')
    expect(html).toContain('state-crit')
    expect(html).toContain('state-info')
  })
})

describe('catalog', () => {
  it('has the same profile keys in both languages', () => {
    const keys = (o: unknown) => Object.keys((o as { dashboards: { profiles: object } }).dashboards.profiles).sort()
    expect(keys(ko)).toEqual(keys(dashEn))
  })
})
