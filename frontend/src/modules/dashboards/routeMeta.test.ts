import { describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import { resolveRouteMeta } from '@/utils/aiContext/routeMatcher'
import { dashboardsModule } from './contract'

// The floating chat names the page it is on from its address (utils/aiContext/routeMatcher): each address of the
// dashboards module is a page of its own, not "other", titled by its menu entry's catalog key.

const keyIn = (catalog: unknown, key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], catalog)

describe("the dashboards module's pages as the floating chat names them", () => {
  it('names every route of the contract, an id in place of its parameter', () => {
    const pages = dashboardsModule.routes.map((r) => resolveRouteMeta(`/${r.path.replace(':id', 'web-red-1').replace(':approvalId', 'ap-1').replace(':uid', 'abc')}`))
    expect(pages.map((p) => p.pageType)).toEqual(['dashboards', 'dashboard-new', 'dashboards-import', 'dashboard-preview', 'dashboards', 'dashboard-view', 'dashboard-edit', 'dashboard-history', 'explore', 'metrics', 'logs', 'traces', 'profiles', 'coverage', 'service-map', 'app-map'])
    for (const i of [5, 6, 7]) expect(pages[i]).toMatchObject({ resourceName: 'web-red-1', titleKey: 'nav.dashboards' })
    // a draft's address holds an approval's id and a Grafana link's a uid, which are no dashboard of the chat's to name
    for (const i of [1, 2, 3, 4]) expect(pages[i].resourceName).toBeUndefined()
    for (const p of pages) {
      expect(keyIn(en, p.titleKey ?? ''), p.path).toEqual(expect.any(String))
      expect(keyIn(ko, p.titleKey ?? ''), p.path).toEqual(expect.any(String))
    }
  })

  it("titles each menu entry's page by the entry's own key", () => {
    for (const item of dashboardsModule.menus.flatMap((m) => m.items)) {
      // Data sources leads to the Admin clusters page, which is no page of this module
      if (item.href.startsWith('/admin/')) continue
      expect(resolveRouteMeta(item.href).titleKey, item.href).toBe(item.label)
    }
  })

  it('keeps an address under a dashboard that is no route of the module as another page', () => {
    expect(resolveRouteMeta('/dashboards/a/b').pageType).toBe('other')
    expect(resolveRouteMeta('/dashboards/a/edit/b').pageType).toBe('other')
    expect(resolveRouteMeta('/explorer').pageType).toBe('other')
  })
})
