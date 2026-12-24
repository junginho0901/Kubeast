import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { blankDashboard, settingsForm } from './draft'
import SettingsEditor from './SettingsEditor'

// Moving a dashboard to another cluster is its owner's alone (dashboards-service refuses anyone else's save that
// changes the cluster): the settings show the cluster picker to the owner and for a new dashboard, and to anyone else
// the cluster as text with the owner-only line, as the visibility.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const form = settingsForm({ ...blankDashboard('c1'), metadata: { name: 'web', title: 'Web', scope: { cluster: 'c1' } } }, 'shared')
const clusters = [{ id: 'c1', name: 'Cluster one' }, { id: 'c2', name: 'Cluster two' }]
const settings = (ownsIt: boolean, isNew = false) => renderToStaticMarkup(createElement(I18nextProvider, { i18n },
  createElement(SettingsEditor, { form, problems: [], onChange: vi.fn(), isNew, ownsIt, clusters })))

describe("the settings' cluster", () => {
  it('is a picker for the owner and for a new dashboard', () => {
    for (const html of [settings(true), settings(true, true)]) {
      expect(html).toContain('data-testid="settings-cluster"')
      expect(html).not.toContain('data-testid="settings-cluster-kept"')
      expect(/data-testid="settings-cluster"[^>]*>.*?<span class="truncate">Cluster one<\/span>/.test(html)).toBe(true)
    }
  })

  it('is text with the owner-only line for anyone else, and no picker', () => {
    const html = settings(false)
    expect(html).not.toContain('data-testid="settings-cluster"')
    // the other cluster is not on the screen in any form (the dropdown's own choices are in settingsClusterChoices.test.ts)
    expect(html).not.toContain('Cluster two')
    const kept = /<input[^>]*data-testid="settings-cluster-kept"[^>]*>/.exec(html)?.[0] ?? ''
    expect(kept).toContain('value="Cluster one"')
    expect(kept).toContain('readOnly=""')
    expect(html.split("Only the dashboard&#x27;s owner changes this.").length - 1).toBe(2)
  })
})
