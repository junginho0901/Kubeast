import { readFileSync } from 'node:fs'
import { lazy } from 'react'
import { describe, expect, it } from 'vitest'

import type { MenuSwitch, ModuleContract } from '@/modules/contract'
import { MODULES, alertTabs, drawerTabs, enabledModules, menuGroups, moduleRedirects, moduleRoutes, redirectAddress } from '@/modules/registry'
import { ADMIN_PAGE_PERMISSIONS } from '@/utils/adminAccess'

const SWITCHES: MenuSwitch[] = ['ai', 'alerts', 'cost', 'policyReports', 'investigations', 'hygiene', 'accessRequests', 'accessReview', 'networkPath']
const all = (value: boolean) => Object.fromEntries(SWITCHES.map((s) => [s, value])) as Record<MenuSwitch, boolean>

// A module that is not on: its menus and its routes never show.
const offModule: ModuleContract = {
  name: 'dashboards',
  stage: 'alpha',
  enabledByDefault: false,
  menus: [{ id: 'observability', label: 'nav.observability', order: 15, items: [{ label: 'nav.dashboards', href: '/dashboards', order: 10 }] }],
  routes: [{ path: 'dashboards', page: lazy(() => Promise.resolve({ default: () => null })) }],
  redirects: [{ path: 'old-dashboards', to: '/dashboards' }],
}

// Every key auth-service's catalog holds (/auth/permissions, which its tests hold to this file).
function catalogKeys(): string[] {
  const catalog = JSON.parse(readFileSync('../services/auth-service-go/internal/handler/testdata/permission_catalog.json', 'utf8')) as { permissions: { key: string }[] }[]
  return catalog.flatMap((c) => c.permissions.map((p) => p.key))
}

// The address a menu entry opens, as a route writes it: no leading slash, no query.
const routePath = (href: string) => href.replace(/^\//, '').split('?')[0]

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

  it('turns on a module the chart turns on, as /cluster/features names it, and console whatever it names', () => {
    const named = (on: string[]) => enabledModules([...MODULES, offModule], on).map((m) => m.name)
    expect(named(['console', 'dashboards'])).toEqual(['console', 'dashboards'])
    expect(named(['dashboards'])).toEqual(['console', 'dashboards'])
    expect(named(['console'])).toEqual(['console'])
    expect(named(['deploy', 'ci'])).toEqual(['console'])
    expect(named([])).toEqual(['console'])
    const on = enabledModules([...MODULES, offModule], ['console', 'dashboards'])
    expect(menuGroups(all(true), on).flatMap((g) => g.items.map((i) => i.href))).toContain('/dashboards')
    expect(moduleRoutes(on).map((r) => r.path)).toContain('dashboards')
    expect(moduleRedirects(on).map((r) => r.path)).toContain('old-dashboards')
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

  it('gives no route of a module that is not on, and each address of the modules once, none of them the core\'s', () => {
    expect(moduleRoutes(enabledModules([...MODULES, offModule])).map((r) => r.path)).not.toContain('dashboards')
    expect(moduleRoutes([])).toEqual([])
    const paths = MODULES.flatMap((m) => m.routes.map((r) => r.path))
    expect(new Set(paths).size).toBe(paths.length)
    for (const core of ['login', 'setup', 'account']) expect(paths).not.toContain(core)
    expect(paths.filter((p) => p.includes('*'))).toEqual([])
  })

  it('opens every menu entry on a route of its own module', () => {
    for (const m of MODULES) {
      const paths = m.routes.map((r) => r.path)
      for (const group of m.menus) for (const item of group.items) expect(paths, `${m.name} ${item.href}`).toContain(routePath(item.href))
    }
  })

  it('opens an admin page for the keys adminAccess gives its address, each a key of the catalog', () => {
    const catalog = catalogKeys()
    expect(catalog).toContain('admin.audit.read')
    for (const m of MODULES) {
      const adminEntries = m.menus.filter((g) => g.adminOnly).flatMap((g) => g.items.map((i) => routePath(i.href)))
      for (const route of m.routes) {
        const keys = ADMIN_PAGE_PERMISSIONS[`/${route.path}`]
        expect(!!route.admin, route.path).toBe(!!keys)
        if (adminEntries.includes(route.path)) expect(route.admin, route.path).toBe(true)
        for (const key of keys ?? []) expect(catalog, route.path).toContain(key)
      }
    }
  })

  it('opens Cluster Hygiene to a grant of the whole cluster only, as k8s-service reads the report', () => {
    const route = MODULES.flatMap((m) => m.routes).find((r) => r.path === 'cluster/hygiene')
    const holds = (...keys: string[]) => (perm: string) => keys.includes(perm)
    expect(route?.allows).toBeDefined()
    expect([
      route!.allows!({ has: holds('resource.hygiene.scan'), clusterNamespaces: null }),
      route!.allows!({ has: holds('resource.hygiene.scan'), clusterNamespaces: ['team-a'] }),
      route!.allows!({ has: holds('admin.hygiene.read'), clusterNamespaces: ['team-a'] }),
      route!.allows!({ has: holds('resource.objects.read'), clusterNamespaces: null }),
    ]).toEqual([true, false, true, false])
  })

  it('sends each old address on to a screen there is, with the query and hash where the screen moved', () => {
    expect(moduleRedirects(enabledModules([...MODULES, offModule])).map((r) => r.path)).not.toContain('old-dashboards')
    const redirects = moduleRedirects()
    const at = (path: string, params: Record<string, string>, search: string, hash: string) =>
      redirectAddress(redirects.find((r) => r.path === path)!, params, search, hash)
    expect([
      at('namespaces', {}, '?cluster=self', '#x'),
      at('resources/:namespace', { namespace: 'shop' }, '?cluster=self', ''),
      at('topology/:namespace', { namespace: 'a b' }, '?cluster=self', ''),
      at('network/:namespace', { namespace: 'shop' }, '?cluster=self', ''),
      at('admin/node-shell', {}, '?cluster=self', '#x'),
      at('admin/cluster-hygiene', {}, '?cluster=self', ''),
    ]).toEqual([
      '/cluster/namespaces?cluster=self#x',
      '/workloads/pods',
      '/cluster/resource-graph?namespace=a%20b',
      '/network/services',
      '/account?cluster=self#node-shell',
      '/cluster/hygiene?cluster=self',
    ])
    const screens = [...moduleRoutes().map((r) => r.path), 'account']
    const paths = [...moduleRoutes().map((r) => r.path), ...redirects.map((r) => r.path)]
    expect(new Set(paths).size).toBe(paths.length)
    for (const r of redirects) {
      const to = redirectAddress(r, { namespace: 'shop' }, '', '')
      expect(screens, r.path).toContain(to.replace(/^\//, '').split(/[?#]/)[0])
    }
  })

  it('gives the drawer the tabs of the modules on by their order, console\'s Info and YAML', () => {
    const off = { ...offModule, drawerTabs: [{ id: 'dashboard', defaultLabel: 'Dashboard', icon: () => null, order: 15 }] }
    expect(drawerTabs(enabledModules([...MODULES, off])).map((t) => t.id)).toEqual(['info', 'yaml'])
    expect(drawerTabs(enabledModules([...MODULES, off], ['dashboards'])).map((t) => t.id)).toEqual(['info', 'dashboard', 'yaml'])
    expect(drawerTabs([...MODULES, { ...off, alwaysOn: true }]).map((t) => t.id)).toEqual(['info', 'dashboard', 'yaml'])
    const tabs = MODULES.flatMap((m) => m.drawerTabs ?? [])
    expect(new Set(tabs.map((t) => t.id)).size).toBe(tabs.length)
    expect(new Set(tabs.map((t) => t.order)).size).toBe(tabs.length)
  })

  it('gives the alert window the tabs of the modules on by their order, and none today', () => {
    const panel = lazy(() => Promise.resolve({ default: () => null }))
    const tabbed = { ...offModule, alertTabs: [{ id: 'graphs', defaultLabel: 'Graphs', order: 20, panel }, { id: 'logs', defaultLabel: 'Logs', order: 10, panel }] }
    expect(alertTabs()).toEqual([])
    expect(alertTabs(enabledModules([...MODULES, tabbed])).map((t) => t.id)).toEqual([])
    expect(alertTabs(enabledModules([...MODULES, tabbed], ['dashboards'])).map((t) => t.id)).toEqual(['logs', 'graphs'])
  })

  it('waits for AI on the page of each entry shown only with AI on, and on no other', () => {
    for (const m of MODULES) {
      const withAI = m.menus.flatMap((g) => g.items.filter((i) => i.when === 'ai' || i.when === 'investigations').map((i) => routePath(i.href)))
      for (const route of m.routes) expect(!!route.ai, route.path).toBe(withAI.includes(route.path))
    }
  })
})
