import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { ConfirmContext } from '@/services/confirm'
import { addDashboardsStrings } from '../strings'
import type { LibraryRef } from '../model'
import LibrarySection from './LibrarySection'

// The panel editor's library part: a link whose content was not read (tooLarge, missing) holds no content the form
// could be saved over, so "Save changes to the library panel" is not offered however the form was typed into.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

function section(link: LibraryRef, kept?: object): string {
  const qc = new QueryClient()
  if (kept) qc.setQueryData(['dashboards', 'library', 'one', link.id], kept)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(ConfirmContext.Provider, { value: async () => true },
    createElement(LibrarySection, {
      link, written: { kind: 'text', title: 'x' } as never, changed: true, cluster: 'c1', defaultName: 'n',
      onLink: () => {}, onUnlink: () => {}, onSaved: () => {},
    } as never)))))
}

describe('the library part of the panel editor', () => {
  const id = '00000000-0000-4000-8000-0000000000aa'
  it('offers to save a changed form to a library panel that was read', () => {
    expect(section({ id, name: 'Big', version: 3, uses: 5 })).toContain('data-testid="library-save-changes"')
  })
  it('does not for one that is "view only" for this person, and says so', () => {
    const html = section({ id, name: 'Big', version: 3, uses: 5 }, { id, can_edit: false, edit_access: 'owner' })
    expect(html).not.toContain('data-testid="library-save-changes"')
    expect(html).toContain('This library item is view only')
    expect(html).toContain('data-testid="library-unlink"')
  })
  it('does not call one "view only" that the person may not change for another reason', () => {
    const html = section({ id, name: 'Big', version: 3, uses: 5 }, { id, can_edit: false, edit_access: 'inherit' })
    expect(html).not.toContain('data-testid="library-save-changes"')
    expect(html).toContain('no write access to its cluster')
    expect(html).not.toContain('is view only')
  })
  it('does not for one too large to be read, and says so', () => {
    const html = section({ id, name: 'Big', version: 3, uses: 5, tooLarge: true })
    expect(html).not.toContain('data-testid="library-save-changes"')
    expect(html).toContain('not shown')
  })
  it('does not for one that is missing', () => {
    expect(section({ id, missing: true })).not.toContain('data-testid="library-save-changes"')
  })
  it('does not offer to unlink one that is missing, whose content is not here', () => {
    const html = section({ id, missing: true })
    expect(html).not.toContain('data-testid="library-unlink"')
    expect(html).not.toContain('Unlinking keeps')
    expect(html).toContain('You may not read the library panel of this panel, or it is not there')
    expect(section({ id, name: 'Big', version: 3, uses: 5 })).toContain('data-testid="library-unlink"')
  })
})
