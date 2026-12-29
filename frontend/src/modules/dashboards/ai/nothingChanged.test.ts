import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { renderToStaticMarkup } from '@/testing/renderMarkup'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import en from '../locales/en.json'
import ko from '../locales/ko.json'
import { Notices } from './Notices'

describe('an answer whose changes were all dropped', () => {
  it('has words on the screen for a part dropped', () => {
    const html = renderToStaticMarkup(createElement(Notices, { items: [{ id: 'part_dropped' }] }))
    expect(html).toContain('dashboards.aiFacts.notice.part_dropped')
    expect(en.dashboards.aiFacts.notice.part_dropped).toBeTruthy()
    expect(ko.dashboards.aiFacts.notice.part_dropped).toBeTruthy()
  })

  it('has words on the screen', () => {
    const html = renderToStaticMarkup(createElement(Notices, { items: [{ id: 'nothing_changed' }] }))
    expect(html).toContain('dashboards.aiFacts.notice.nothing_changed')
    expect(en.dashboards.aiFacts.notice.nothing_changed).toBeTruthy()
    expect(ko.dashboards.aiFacts.notice.nothing_changed).toBeTruthy()
  })
})
