import { createElement, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import en from '../../i18n/locales/en.json'
import type { PopoverProps } from '@/components/ui/Popover'
import ResourceTypePicker from './ResourceTypePicker'
import SearchSettings from './SearchSettings'

// The Advanced Search toolbar's panels that close on a press outside close on Escape too: each is the shared Popover
// (which does both), handed its open state, its closer and its button's ref.
const calls = vi.hoisted(() => [] as PopoverProps[])
vi.mock('@/components/ui/Popover', () => ({ default: (props: PopoverProps) => { calls.push(props); return null } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { calls.length = 0 })

const render = <P extends object>(component: FunctionComponent<P>, props: P) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(component, props)))

describe('Advanced Search toolbar panels on Escape', () => {
  it.each([
    ['Select resources', () => render(ResourceTypePicker, { selected: new Set<string>(), onChange: () => {} })],
    ['Settings', () => render(SearchSettings, { maxItemsPerResource: 10000, setMaxItemsPerResource: () => {}, refetchIntervalMs: 0, setRefetchIntervalMs: () => {} })],
  ])('%s hands its closed state, its button and its closer to Popover', (name, draw) => {
    const html = draw()
    expect(html).toContain(name)
    expect(calls).toHaveLength(1)
    const { open, anchorRef, onClose } = calls[0]
    expect(open).toBe(false)
    expect(anchorRef).toEqual({ current: null })
    expect(typeof onClose).toBe('function')
  })
})
