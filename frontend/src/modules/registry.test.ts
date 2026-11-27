import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import type { MenuSwitch, ModuleContract } from '@/modules/contract'
import { MODULES, enabledModules, menuGroups } from '@/modules/registry'

const SWITCHES: MenuSwitch[] = ['ai', 'alerts', 'cost', 'policyReports', 'investigations', 'hygiene', 'accessRequests', 'accessReview']
const all = (value: boolean) => Object.fromEntries(SWITCHES.map((s) => [s, value])) as Record<MenuSwitch, boolean>

// A module that is not on: its menus never show.
const offModule: ModuleContract = {
  name: 'dashboards',
  stage: 'alpha',
  enabledByDefault: false,
  menus: [{ id: 'observability', label: 'nav.observability', order: 15, items: [{ label: 'nav.dashboards', href: '/dashboards', order: 10 }] }],
}

// The menu keys auth-service gives out (internal/handler/role.go allPermissions).
function menuKeysOfTheCatalog(): string[] {
  const role = readFileSync('../services/auth-service-go/internal/handler/role.go', 'utf8')
  return [...role.matchAll(/\{"(menu\.[a-z*]+)", "/g)].map((m) => m[1])
}

describe('module registry', () => {
  it('has console on, always, and no other module', () => {
    expect(enabledModules().map((m) => m.name)).toEqual(['console'])
    expect(enabledModules([...MODULES, offModule]).map((m) => m.name)).toEqual(['console'])
  })

  it('gives no menu of a module that is not on', () => {
    const hrefs = menuGroups(all(true), enabledModules([...MODULES, offModule])).flatMap((g) => g.items.map((i) => i.href))
    expect(hrefs).not.toContain('/dashboards')
    expect(menuGroups(all(true), [])).toEqual([])
  })

  it('puts the groups and their entries in the order the contracts give, a module on between two of console', () => {
    const on = { ...offModule, alwaysOn: true }
    const ids = menuGroups(all(true), enabledModules([...MODULES, on])).map((g) => g.id)
    expect(ids.slice(0, 3)).toEqual(['core', 'observability', 'cluster'])
    for (const group of menuGroups(all(true))) {
      const orders = group.items.map((i) => i.order)
      expect(orders).toEqual([...orders].sort((a, b) => a - b))
      expect(new Set(orders).size).toBe(orders.length)
    }
  })

  it('opens each group with one menu key of the catalog, or with the admin pages own keys', () => {
    const catalog = menuKeysOfTheCatalog()
    expect(catalog).toContain('menu.dashboard')
    for (const group of MODULES.flatMap((m) => m.menus)) {
      if (group.adminOnly) {
        expect(group.requiredPermission).toBeUndefined()
        continue
      }
      expect(catalog, group.id).toContain(group.requiredPermission)
    }
  })

  it('lists each page once and shows an entry with a switch only while it is on', () => {
    const hrefs = MODULES.flatMap((m) => m.menus.flatMap((g) => g.items.map((i) => i.href)))
    expect(new Set(hrefs).size).toBe(hrefs.length)
    const onHrefs = menuGroups(all(true)).flatMap((g) => g.items.map((i) => i.href))
    const offHrefs = menuGroups(all(false)).flatMap((g) => g.items.map((i) => i.href))
    expect(onHrefs).toEqual(hrefs)
    const switched = MODULES.flatMap((m) => m.menus.flatMap((g) => g.items.filter((i) => i.when).map((i) => i.href)))
    expect(offHrefs).toEqual(hrefs.filter((h) => !switched.includes(h)))
    for (const s of SWITCHES) {
      const one = menuGroups({ ...all(false), [s]: true }).flatMap((g) => g.items.map((i) => i.href))
      const own = MODULES.flatMap((m) => m.menus.flatMap((g) => g.items.filter((i) => i.when === s).map((i) => i.href)))
      expect(own.length, s).toBeGreaterThan(0)
      expect(one.filter((h) => !offHrefs.includes(h)), s).toEqual(own)
    }
  })
})
