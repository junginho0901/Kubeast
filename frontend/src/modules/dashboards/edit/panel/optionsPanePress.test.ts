import { mount } from '@/testing/renderTest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import type { Panel } from '../../model'
import { panelForm } from '../draft'
import OptionsPane from './OptionsPane'

const form = panelForm({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } as Panel)

describe('an option group', () => {
  it('opens and shuts on a press', async () => {
    const m = await mount(createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } }) }, createElement(OptionsPane, {
      form, update: () => {}, problem: () => undefined, autoTitle: '', autoUnit: null, autoRange: null,
      place: { section: '', x: '', y: '', w: '', h: '' } as never, setPlace: () => {}, placeNumbers: false, sections: [],
    })))
    const row = () => m.find('panel-group-frame')?.childNodes[0] ?? null
    const shown = () => row()?.attributes['aria-expanded']
    expect(shown()).toBe('false')
    await m.click(row())
    expect(shown()).toBe('true')
    await m.click(row())
    expect(shown()).toBe('false')
    await m.unmount()
  })
})
