import { readFileSync } from 'node:fs'
import { lazy } from 'react'
import { describe, expect, it } from 'vitest'

import type { MenuSwitch, ModuleContract } from '@/modules/contract'
import { MODULES, alertPanels, alertTabs, drawerTabs, enabledModules, menuGroups, moduleRedirects, moduleRoutes, redirectAddress } from '@/modules/registry'
import { ADMIN_PAGE_PERMISSIONS } from '@/utils/adminAccess'

const SWITCHES: MenuSwitch[] = ['ai', 'alerts', 'fleet', 'cost', 'policyReports', 'investigations', 'hygiene', 'accessRequests', 'accessReview', 'networkPath', 'obsAny', 'obsMetrics', 'obsLogs', 'obsTraces', 'obsProfiles', 'obsCalls', 'obsCoverage', 'obsStores', 'alertTargets']
// Switches that hold no entry: each signal line (Metrics, Logs, Traces, Profiles) has its entry now.
const SIGNAL_SWITCHES: MenuSwitch[] = []
const all = (value: boolean) => Object.fromEntries(SWITCHES.map((s) => [s, value])) as Record<MenuSwitch, boolean>

// A module that is not on, with what the dashboards contract has not (an old address): its menus and its routes never show.
const offModule: ModuleContract = {
  name: 'deploy',
  stage: 'alpha',
  enabledByDefault: false,
  menus: [{ id: 'delivery', label: 'nav.delivery', order: 16, items: [{ label: 'nav.deploys', href: '/deploys', order: 10 }] }],
  routes: [{ path: 'deploys', page: lazy(() => Promise.resolve({ default: () => null })) }],
  redirects: [{ path: 'old-deploys', to: '/deploys' }],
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
    expect(named(['deploy', 'ci'])).toEqual(['console', 'deploy'])
    expect(named([])).toEqual(['console'])
    const on = enabledModules([...MODULES, offModule], ['console', 'dashboards', 'deploy'])
    expect(menuGroups(all(true), on).flatMap((g) => g.items.map((i) => i.href))).toEqual(expect.arrayContaining(['/dashboards', '/deploys']))
    expect(moduleRoutes(on).map((r) => r.path)).toEqual(expect.arrayContaining(['dashboards', 'dashboards/:id', 'deploys']))
    expect(moduleRedirects(on).map((r) => r.path)).toContain('old-deploys')
  })

  it('gives no menu of a module that is not on', () => {
    const hrefs = menuGroups(all(true), enabledModules([...MODULES, offModule])).flatMap((g) => g.items.map((i) => i.href))
    expect(hrefs).not.toContain('/dashboards')
    expect(hrefs).not.toContain('/deploys')
    expect(menuGroups(all(true), [])).toEqual([])
  })

  it('puts the groups and their entries in the order the contracts give, a module on between two of console', () => {
    const ids = menuGroups(all(true), enabledModules(MODULES, ['dashboards'])).map((g) => g.id)
    expect(ids.slice(0, 3)).toEqual(['core', 'observability', 'cluster'])
    for (const group of menuGroups(all(true), enabledModules(MODULES, ['dashboards']))) {
      const orders = group.items.map((i) => i.order)
      expect(orders).toEqual([...orders].sort((a, b) => a - b))
      expect(new Set(orders).size).toBe(orders.length)
    }
    const groupOrders = MODULES.flatMap((m) => m.menus.map((g) => g.order))
    expect(new Set(groupOrders).size).toBe(groupOrders.length)
  })

  // console's groups open on a menu key; a module's on a key of its own (the dashboards' on resource.dashboard.read,
  // with no menu.* key of their own)
  it('opens each group with one menu key of the catalog, a module\'s with a key of the catalog, or with the admin pages own keys', () => {
    const catalog = menuKeysOfTheCatalog()
    const keys = catalogKeys()
    expect(catalog).toContain('menu.dashboard')
    for (const m of MODULES) {
      for (const group of m.menus) {
        if (group.adminOnly) {
          expect(group.requiredPermission).toBeUndefined()
          continue
        }
        expect(m.alwaysOn ? catalog : keys, `${m.name} ${group.id}`).toContain(group.requiredPermission)
      }
    }
    expect(MODULES.find((m) => m.name === 'dashboards')?.menus.map((g) => g.requiredPermission)).toEqual(['resource.dashboard.read'])
  })

  it('lists each page once and shows an entry with a switch only while it is on', () => {
    const everyHref = MODULES.flatMap((m) => m.menus.flatMap((g) => g.items.map((i) => i.href)))
    expect(new Set(everyHref).size).toBe(everyHref.length)
    // every module on: the dashboards module is off by default, and its Explore entry has a switch
    const on = enabledModules(MODULES, MODULES.map((m) => m.name))
    const hrefs = on.flatMap((m) => m.menus.flatMap((g) => g.items.map((i) => i.href)))
    const onHrefs = menuGroups(all(true), on).flatMap((g) => g.items.map((i) => i.href))
    const offHrefs = menuGroups(all(false), on).flatMap((g) => g.items.map((i) => i.href))
    // the groups come in their own order, so the lists are compared as sets of pages
    expect([...onHrefs].sort()).toEqual([...hrefs].sort())
    const switched = MODULES.flatMap((m) => m.menus.flatMap((g) => g.items.filter((i) => i.when).map((i) => i.href)))
    expect([...offHrefs].sort()).toEqual(hrefs.filter((h) => !switched.includes(h)).sort())
    for (const s of SWITCHES) {
      const one = menuGroups({ ...all(false), [s]: true }, on).flatMap((g) => g.items.map((i) => i.href))
      const own = MODULES.flatMap((m) => m.menus.flatMap((g) => g.items.filter((i) => i.when === s).map((i) => i.href)))
      if (SIGNAL_SWITCHES.includes(s)) {
        expect(own, s).toEqual([])
        continue
      }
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
      for (const group of m.menus) for (const item of group.items) {
        // the one line that leads to a page of another module: Data sources opens the console's Admin clusters page, where the stores are kept
        if (item.href === '/admin/clusters#stores') continue
        expect(paths, `${m.name} ${item.href}`).toContain(routePath(item.href))
      }
    }
    const consolePaths = MODULES.find((m) => m.name === 'console')!.routes.map((r) => r.path)
    expect(consolePaths).toContain('admin/clusters')
    expect(consolePaths).toContain('admin/data-sources')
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
    expect(moduleRedirects(enabledModules([...MODULES, offModule])).map((r) => r.path)).not.toContain('old-deploys')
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
    expect(drawerTabs(enabledModules([...MODULES, off], ['deploy'])).map((t) => t.id)).toEqual(['info', 'dashboard', 'yaml'])
    // the list given whole holds every module's tabs, the dashboards' Related panels (order 15) and App map (order 17) too
    expect(drawerTabs([...MODULES, { ...off, alwaysOn: true }]).map((t) => t.id)).toEqual(['info', 'relatedPanels', 'dashboard', 'appMap', 'yaml'])
    const tabs = MODULES.flatMap((m) => m.drawerTabs ?? [])
    expect(new Set(tabs.map((t) => t.id)).size).toBe(tabs.length)
    expect(new Set(tabs.map((t) => t.order)).size).toBe(tabs.length)
  })

  it('gives the alert window the tabs of the modules on by their order, and none today', () => {
    const panel = lazy(() => Promise.resolve({ default: () => null }))
    const tabbed = { ...offModule, alertTabs: [{ id: 'graphs', defaultLabel: 'Graphs', order: 20, panel }, { id: 'logs', defaultLabel: 'Logs', order: 10, panel }] }
    expect(alertTabs()).toEqual([])
    expect(alertTabs(enabledModules([...MODULES, tabbed])).map((t) => t.id)).toEqual([])
    expect(alertTabs(enabledModules([...MODULES, tabbed], ['deploy'])).map((t) => t.id)).toEqual(['logs', 'graphs'])
  })

  it('gives the alert window the Details panels of the modules on by their order', () => {
    const panel = lazy(() => Promise.resolve({ default: () => null }))
    const panelled = { ...offModule, alertPanels: [{ id: 'b', order: 20, panel }, { id: 'a', order: 10, panel }] }
    expect(alertPanels(enabledModules([...MODULES, panelled])).map((p) => p.id)).toEqual([])
    expect(alertPanels(enabledModules([...MODULES, panelled], ['deploy'])).map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('waits for AI on the page of each entry shown only with AI on, and on no other', () => {
    for (const m of MODULES) {
      const withAI = m.menus.flatMap((g) => g.items.filter((i) => i.when === 'ai' || i.when === 'investigations').map((i) => routePath(i.href)))
      for (const route of m.routes) expect(!!route.ai, route.path).toBe(withAI.includes(route.path))
    }
  })
  it('puts the GitOps group between Helm and Custom Resources on the cluster menu key, each of its lines with a route of its own', () => {
    const groups = menuGroups(all(true), enabledModules(MODULES, []))
    const ids = groups.map((g) => g.id)
    expect(ids.indexOf('gitops')).toBe(ids.indexOf('helm') + 1)
    expect(ids.indexOf('customResources')).toBe(ids.indexOf('gitops') + 1)
    const gitops = MODULES.flatMap((m) => m.menus).find((g) => g.id === 'gitops')
    expect(gitops?.requiredPermission).toBe('menu.cluster')
    expect(gitops?.items.map((i) => i.href)).toEqual(['/gitops/argocd', '/gitops/flux', '/gitops/rollouts'])
    const paths = moduleRoutes(enabledModules(MODULES, [])).map((r) => r.path)
    expect(paths).toEqual(expect.arrayContaining(['gitops/argocd', 'gitops/flux', 'gitops/rollouts']))
  })

  it('serves the App map address with the dashboards module and no menu line of its own', () => {
    expect(moduleRoutes(enabledModules(MODULES, [])).map((r) => r.path)).not.toContain('app-map')
    expect(moduleRoutes(enabledModules(MODULES, ['dashboards'])).map((r) => r.path)).toContain('app-map')
    const hrefs = MODULES.flatMap((m) => m.menus.flatMap((g) => g.items.map((i) => i.href)))
    expect(hrefs).not.toContain('/app-map')
  })
})
