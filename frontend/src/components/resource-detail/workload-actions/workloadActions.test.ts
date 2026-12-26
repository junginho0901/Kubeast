import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '../../../i18n/locales/en.json'
import ko from '../../../i18n/locales/ko.json'
import { ResourceDetailContext, type ResourceDetailTarget } from '../../ResourceDetailContext'
import ResourceDetailDrawer from '../../ResourceDetailDrawer'
import { ConfirmContext } from '@/services/confirm'
import { consoleModule } from '@/modules/console/contract'
import { DeploymentTable } from '@/pages/workloads/deployments/DeploymentTable'
import { DaemonSetTable } from '@/pages/workloads/daemonsets/DaemonSetTable'
import { StatefulSetTable } from '@/pages/workloads/statefulsets/StatefulSetTable'
import type { DaemonSetInfo, DeploymentInfo, StatefulSetInfo } from '@/services/api'
import { WorkloadActionBody, type WorkloadActionBodyProps } from './WorkloadActionBody'
import { WorkloadMenuItems } from './WorkloadRowMenu'
import { imageProblem, parseReplicas, rowMenuKey, scrollMovesButton, scalingHpa, specReplicas, templateContainers, workloadActionReady, workloadActionsFor, workloadActionsOf, workloadEditPermission, WORKLOAD_RESTART_PERMISSION, type WorkloadAction } from './workloadActions'

// The buttons of a Deployment, StatefulSet or DaemonSet: which a kind has, who sees them (the permission the AI asks for
// the same change), and what the confirm window says before anything is sent.

const granted = new Set<string>()
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: (p: string) => granted.has(p) }) }))
let features: Record<string, unknown> | undefined
vi.mock('@/hooks/usePrometheusQuery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/usePrometheusQuery')>()),
  useClusterFeatures: () => ({ data: features }),
}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
// the drawer's Info view is not under test here: its header is
vi.mock('../WorkloadInfo', () => ({ default: () => null }))
vi.mock('../PolicyViolations', () => ({ default: () => null }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en', fallbackLng: 'en', ns: ['translation', 'detail'], defaultNS: 'translation',
    resources: { en: { translation: en, detail: {} } }, interpolation: { escapeValue: false },
  })
})
beforeEach(() => {
  granted.clear()
  features = undefined
})

const render = (el: ReactElement, seed: [unknown[], unknown][] = []) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  for (const [key, value] of seed) qc.setQueryData(key, value)
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, el)))
}

const ARGO = { enabled: true, mode: 'block', trackingAnnotation: 'argocd.argoproj.io/tracking-id' }
const workload = (kind: string, extra: Record<string, unknown> = {}, annotations: Record<string, string> = {}) => ({
  apiVersion: 'apps/v1', kind,
  metadata: { name: 'web', namespace: 'shop', annotations },
  spec: {
    ...(kind === 'DaemonSet' ? {} : { replicas: 2 }),
    template: { spec: { initContainers: [{ name: 'setup', image: 'busybox:1.37' }], containers: [{ name: 'app', image: 'nginx:1.27' }, { name: 'sidecar', image: 'envoy:v1.33' }] } },
    ...extra,
  },
})
const managed = (kind: string) => workload(kind, {}, { 'argocd.argoproj.io/tracking-id': `the-app:apps/${kind}:shop/web` })

describe('the actions of a kind', () => {
  it('Deployment and StatefulSet restart, scale and set image; a DaemonSet has no replicas to scale; other kinds none', () => {
    expect(workloadActionsOf('Deployment')).toEqual(['restart', 'scale', 'image'])
    expect(workloadActionsOf('StatefulSet')).toEqual(['restart', 'scale', 'image'])
    expect(workloadActionsOf('DaemonSet')).toEqual(['restart', 'image'])
    for (const kind of ['ReplicaSet', 'Job', 'CronJob', 'Pod']) expect(workloadActionsOf(kind), kind).toEqual([])
  })

  it('a holder of the kind\'s edit permission does every action; of the Restart key alone, Restart; of neither, none', () => {
    const holding = (...permissions: string[]) => (p: string) => permissions.includes(p)
    for (const kind of ['Deployment', 'StatefulSet', 'DaemonSet']) {
      expect(workloadActionsFor(kind, holding(workloadEditPermission(kind))), kind).toEqual(workloadActionsOf(kind))
      expect(workloadActionsFor(kind, holding(workloadEditPermission(kind), WORKLOAD_RESTART_PERMISSION)), kind).toEqual(workloadActionsOf(kind))
      expect(workloadActionsFor(kind, holding(WORKLOAD_RESTART_PERMISSION)), `${kind}: the Restart key`).toEqual(['restart'])
      expect(workloadActionsFor(kind, holding('resource.replicaset.edit', 'resource.workload.rollback')), kind).toEqual([])
    }
    expect(WORKLOAD_RESTART_PERMISSION).toBe('resource.workload.restart')
    expect(workloadActionsFor('ReplicaSet', holding(WORKLOAD_RESTART_PERMISSION, 'resource.replicaset.edit'))).toEqual([])
  })

  it('every action asks the kind\'s edit permission, what the AI asks for k8s_rollout restart, k8s_scale and k8s_patch_resource', () => {
    // services/ai-service/tests/fixtures/tool_screen_permission_cases.json: restart of statefulsets.apps, scale and patch of a deployment
    expect(workloadEditPermission('StatefulSet')).toBe('resource.statefulset.edit')
    expect(workloadEditPermission('Deployment')).toBe('resource.deployment.edit')
    expect(workloadEditPermission('DaemonSet')).toBe('resource.daemonset.edit')
  })

  it('reads the pod template\'s containers, init containers first, and the replicas asked', () => {
    expect(templateContainers(workload('Deployment'))).toEqual([
      { name: 'setup', image: 'busybox:1.37', init: true }, { name: 'app', image: 'nginx:1.27', init: false }, { name: 'sidecar', image: 'envoy:v1.33', init: false },
    ])
    expect(templateContainers(undefined)).toEqual([])
    expect(specReplicas(workload('Deployment'))).toBe(2)
    expect(specReplicas(workload('DaemonSet'))).toBeNull()
  })

  it('takes as replicas what the server takes: a whole number from 0 to 2147483647', () => {
    expect(['0', '3', ' 12 ', '2147483647'].map(parseReplicas)).toEqual([0, 3, 12, 2147483647])
    for (const bad of ['', '-1', '1.5', '1e3', 'three', '2147483648', '0x10']) expect(parseReplicas(bad), bad).toBeNull()
  })

  it('takes as an image what the server takes: not empty, no spaces or control characters, 1024 characters at most', () => {
    expect(imageProblem('registry.example.com/team/app@sha256:0123')).toBeNull()
    expect(imageProblem('')).toBe('empty')
    expect(imageProblem('nginx :1.28')).toBe('spaces')
    expect(imageProblem('nginx:1.28\n')).toBe('spaces')
    expect(imageProblem('a'.repeat(1025))).toBe('long')
  })
})

describe('the confirm window', () => {
  const body = (p: Partial<WorkloadActionBodyProps> & { action: WorkloadAction }) => {
    const props: WorkloadActionBodyProps = {
      kind: 'Deployment', namespace: 'shop', name: 'web', object: workload('Deployment'), readError: null, argoApp: null, blocked: false,
      replicas: '2', onReplicas: () => {}, container: 'app', onContainer: () => {}, image: 'nginx:1.27', onImage: () => {}, busy: false, error: null, ...p,
    }
    return { html: render(createElement(WorkloadActionBody, props)), ready: workloadActionReady(props) }
  }

  it('restart says what changes and on what, and sends once the workload is read', () => {
    const { html, ready } = body({ action: 'restart' })
    expect(html).toContain('Deployment shop/web')
    expect(html).toContain('kubectl.kubernetes.io/restartedAt')
    expect(ready).toBe(true)
    expect(body({ action: 'restart', object: undefined }).ready, 'not read yet').toBe(false)
    expect(body({ action: 'restart', readError: new Error('HTTP 403') }).html).toContain('data-testid="workload-action-read-failed"')
  })

  it('restart of a paused Deployment says why it cannot, and does not send', () => {
    const { html, ready } = body({ action: 'restart', object: workload('Deployment', { paused: true }) })
    expect(html).toContain(en.workloadActions.restart.paused)
    expect(ready).toBe(false)
  })

  it('scale shows the replicas now and sends a new whole number only', () => {
    expect(body({ action: 'scale' }).html).toContain('Replicas now: 2')
    expect(body({ action: 'scale', replicas: '2' }).ready, 'the same').toBe(false)
    expect(body({ action: 'scale', replicas: '5' }).ready).toBe(true)
    expect(body({ action: 'scale', replicas: '0' }).ready, 'down to none').toBe(true)
    const bad = body({ action: 'scale', replicas: '-1' })
    expect(bad.ready).toBe(false)
    expect(bad.html).toContain('Enter a whole number from 0 to 2147483647.')
  })

  it('scale of a workload an HPA scales says the HPA may set the replicas back, and still sends', () => {
    const hpas = [
      { name: 'other', target_ref_kind: 'Deployment', target_ref_name: 'api' },
      { name: 'same-name-other-kind', target_ref_kind: 'StatefulSet', target_ref_name: 'web' },
      { name: 'web-hpa', target_ref_kind: 'Deployment', target_ref_name: 'web' },
    ]
    expect(scalingHpa(hpas, 'Deployment', 'web')).toBe('web-hpa')
    expect(scalingHpa(hpas.slice(0, 2), 'Deployment', 'web'), 'another kind of that name').toBeNull()
    expect(scalingHpa(undefined, 'Deployment', 'web'), 'no list to look in').toBeNull()
    const warned = body({ action: 'scale', hpaName: 'web-hpa', replicas: '5' })
    expect(warned.html).toContain('HPA web-hpa scales this Deployment and may soon set its replicas back.')
    expect(warned.ready).toBe(true)
    expect(body({ action: 'scale', replicas: '5' }).html).not.toContain('data-testid="workload-action-hpa"')
    expect(body({ action: 'restart', hpaName: 'web-hpa' }).html, 'restart does not set replicas').not.toContain('data-testid="workload-action-hpa"')
  })

  it('scale of a workload whose HPAs could not be read says so, as the window of several does, and still sends', () => {
    const unread = body({ action: 'scale', hpaUnread: true, replicas: '5' })
    expect(unread.html).toContain('data-testid="workload-action-hpa-unread"')
    expect(unread.html).toContain('Could not read the HPAs: an autoscaler may set these back.')
    expect(unread.ready).toBe(true)
    expect(body({ action: 'scale', replicas: '5' }).html).not.toContain('workload-action-hpa-unread')
    expect(body({ action: 'restart', hpaUnread: true }).html, 'restart does not set replicas').not.toContain('workload-action-hpa-unread')
  })

  it('set image lists the containers with the init ones marked, shows the image now and sends a different, valid one', () => {
    const { html } = body({ action: 'image' })
    // the closed dropdown draws the chosen container only
    expect(body({ action: 'image', container: 'setup' }).html).toContain('setup (init container)')
    expect(body({ action: 'image', container: 'sidecar' }).html).toContain('>sidecar<')
    expect(html).toContain('Image now: nginx:1.27')
    expect(body({ action: 'image', image: 'nginx:1.27' }).ready, 'the same').toBe(false)
    expect(body({ action: 'image', image: 'nginx:1.28' }).ready).toBe(true)
    expect(body({ action: 'image', container: 'setup', image: 'busybox:1.38' }).ready, 'an init container').toBe(true)
    expect(body({ action: 'image', image: 'nginx 1.28' }).ready).toBe(false)
    expect(body({ action: 'image', container: 'nope', image: 'nginx:1.28' }).ready, 'a name no container has').toBe(false)
  })

  it('an Argo CD Application: warn mode says the next sync reverts it and still sends; block mode refuses to send', () => {
    for (const action of ['restart', 'scale', 'image'] as WorkloadAction[]) {
      const warn = body({ action, argoApp: 'the-app', replicas: '3', image: 'nginx:1.28' })
      expect(warn.html, action).toContain(en.common.gitops.confirm.replace('{{app}}', 'the-app').replace(/"/g, '&quot;'))
      expect(warn.ready, action).toBe(true)
      const block = body({ action, argoApp: 'the-app', blocked: true, replicas: '3', image: 'nginx:1.28' })
      expect(block.html, action).toContain(en.common.gitops.blocked)
      expect(block.ready, action).toBe(false)
    }
  })
})

describe('the drawer header', () => {
  const drawer = (target: ResourceDetailTarget, seed: [unknown[], unknown][]) =>
    render(createElement(ConfirmContext.Provider, { value: async () => true },
      createElement(ResourceDetailContext.Provider, { value: { target, open: () => {}, close: () => {}, goBack: () => {}, canGoBack: false } },
        createElement(ResourceDetailDrawer, { tabs: consoleModule.drawerTabs ?? [] }))), seed)
  const buttons = (html: string) => [...html.matchAll(/data-testid="workload-action-(restart|scale|image)"/g)].map((m) => m[1])
  const plural = { Deployment: 'deployments', StatefulSet: 'statefulsets', DaemonSet: 'daemonsets' } as const
  const editAnswer = (kind: keyof typeof plural, allowed: boolean): [unknown[], unknown] => [['can-i', '', 'patch', 'apps', plural[kind], 'shop', 'web'], allowed]
  const target = (kind: string, rawJson = workload(kind)): ResourceDetailTarget => ({ kind, name: 'web', namespace: 'shop', rawJson })

  it('a holder of the kind\'s edit permission whom the cluster lets patch it sees the kind\'s buttons', () => {
    for (const kind of ['Deployment', 'StatefulSet', 'DaemonSet'] as const) {
      granted.add(workloadEditPermission(kind))
      expect(buttons(drawer(target(kind), [editAnswer(kind, true)])), kind).toEqual(workloadActionsOf(kind))
    }
  })

  it('no buttons without the permission, while the cluster is asked, or when it says no', () => {
    expect(buttons(drawer(target('Deployment'), [editAnswer('Deployment', true)])), 'Read: no edit permission').toEqual([])
    granted.add('resource.deployment.edit')
    expect(buttons(drawer(target('Deployment'), [])), 'asking').toEqual([])
    expect(buttons(drawer(target('Deployment'), [editAnswer('Deployment', false)])), 'cluster says no').toEqual([])
  })

  it('the role editor\'s Restart key alone shows Restart where the cluster lets the person patch the object, as the AI\'s restart', () => {
    granted.add(WORKLOAD_RESTART_PERMISSION)
    for (const kind of ['Deployment', 'StatefulSet', 'DaemonSet'] as const) {
      expect(buttons(drawer(target(kind), [editAnswer(kind, true)])), kind).toEqual(['restart'])
      expect(buttons(drawer(target(kind), [editAnswer(kind, false)])), `${kind}: cluster says no`).toEqual([])
      expect(buttons(drawer(target(kind), [])), `${kind}: asking`).toEqual([])
    }
    granted.add('resource.statefulset.edit')
    expect(buttons(drawer(target('StatefulSet'), [editAnswer('StatefulSet', true)])), 'with the edit permission too').toEqual(['restart', 'scale', 'image'])
    expect(buttons(drawer(target('ReplicaSet'), [[['can-i', '', 'patch', 'apps', 'replicasets', 'shop', 'web'], true]])), 'a kind with no buttons').toEqual([])
  })

  it('none for a workload Argo CD manages while the guard refuses writes; there in warn mode, whose window warns', () => {
    granted.add('resource.deployment.edit')
    features = { gitops: { argocd: ARGO } }
    expect(buttons(drawer(target('Deployment', managed('Deployment')), [editAnswer('Deployment', true)])), 'block').toEqual([])
    features = { gitops: { argocd: { ...ARGO, mode: 'warn' } } }
    expect(buttons(drawer(target('Deployment', managed('Deployment')), [editAnswer('Deployment', true)])), 'warn').toEqual(['restart', 'scale', 'image'])
  })

  it('other kinds have none', () => {
    granted.add('resource.replicaset.edit')
    expect(buttons(drawer(target('ReplicaSet'), [[['can-i', '', 'patch', 'apps', 'replicasets', 'shop', 'web'], true]]))).toEqual([])
  })
})

describe('a list row\'s menu', () => {
  const refs = { tableContainerRef: { current: null }, tableBodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null } }
  const common = { isLoading: false, showNamespaceColumn: true, sortKey: null, setSortKey: () => {}, sortDir: 'asc' as const, setSortDir: () => {},
    currentPage: 1, setCurrentPage: () => {}, totalPages: 1, rowsPerPage: 10, openDetail: () => {}, tr: (_k: string, fb: string) => fb, ...refs }
  const dep = (namespace: string): DeploymentInfo => ({ name: 'web', namespace, replicas: 2, ready_replicas: 2, available_replicas: 2, updated_replicas: 2, image: 'nginx:1.27', labels: null, selector: {}, created_at: '2026-12-01T00:00:00Z', status: 'Running' })
  const deployments = (rows: DeploymentInfo[]) => render(createElement(MemoryRouter, null, createElement(DeploymentTable, { ...common, pagedDeployments: rows, sortedDeploymentsLength: rows.length })))
  const menus = (html: string) => html.split('data-testid="workload-row-menu"').length - 1

  it('a holder of the edit permission gets a menu on each row, named for the row; the column is not there for anyone else', () => {
    expect(menus(deployments([dep('shop')])), 'no permission').toBe(0)
    expect(deployments([dep('shop')])).not.toContain(en.workloadActions.column)
    granted.add('resource.deployment.edit')
    const html = deployments([dep('shop'), dep('team')])
    expect(menus(html)).toBe(2)
    expect(html).toContain('aria-label="Actions for web"')
    expect(html).toContain('aria-haspopup="menu"')
  })

  it('a holder of the Restart key alone gets the column and a menu of Restart only', () => {
    granted.add(WORKLOAD_RESTART_PERMISSION)
    const html = deployments([dep('shop'), dep('team')])
    expect(menus(html)).toBe(2)
    expect(html).toContain(en.workloadActions.column)
    const items = (actions?: readonly WorkloadAction[]) =>
      [...render(createElement(WorkloadMenuItems, { kind: 'Deployment', actions, onPick: () => {} })).matchAll(/workload-row-action-(\w+)/g)].map((m) => m[1])
    expect(items(['restart'])).toEqual(['restart'])
    expect(items(), 'no actions given: the kind\'s').toEqual(['restart', 'scale', 'image'])
  })

  it('no menu in a namespace the server refuses the person writes in, as the list\'s create button', () => {
    granted.add('resource.deployment.edit')
    features = { writeGuardedNamespaces: ['kubeast'] }
    expect(menus(deployments([dep('kubeast'), dep('shop')]))).toBe(1)
  })

  it('a DaemonSet row\'s menu has no Scale; the items are the drawer\'s, in its order', () => {
    granted.add('resource.daemonset.edit')
    const ds: DaemonSetInfo = { name: 'web', namespace: 'shop', desired: 1, current: 1, ready: 1, updated: 1, available: 1, node_selector: {}, images: [], created_at: '', status: 'Running' } as unknown as DaemonSetInfo
    expect(menus(render(createElement(MemoryRouter, null, createElement(DaemonSetTable, { ...common, pagedDaemonSets: [ds], sortedDaemonSetsLength: 1 }))))).toBe(1)
    const items = (kind: string) => [...render(createElement(WorkloadMenuItems, { kind, onPick: () => {} })).matchAll(/workload-row-action-(\w+)/g)].map((m) => m[1])
    expect(items('DaemonSet')).toEqual(['restart', 'image'])
    expect(items('StatefulSet')).toEqual(['restart', 'scale', 'image'])
  })

  it('the column\'s header holds its hidden words in a positioned cell, so a table wider than its scroll box does not widen the page', () => {
    granted.add('resource.deployment.edit').add('resource.statefulset.edit').add('resource.daemonset.edit')
    const ds = { name: 'web', namespace: 'shop', desired: 1, current: 1, ready: 1, updated: 1, available: 1, node_selector: {}, images: [], created_at: '', status: 'Running' } as unknown as DaemonSetInfo
    const sts = { name: 'web', namespace: 'shop', replicas: 1, ready_replicas: 1, available_replicas: 1, created_at: '', status: 'Running' } as unknown as StatefulSetInfo
    const tables: [string, string][] = [
      ['Deployment', deployments([dep('shop')])],
      ['StatefulSet', render(createElement(MemoryRouter, null, createElement(StatefulSetTable, { ...common, searching: false, paged: [sts], filteredLength: 1 })))],
      ['DaemonSet', render(createElement(MemoryRouter, null, createElement(DaemonSetTable, { ...common, pagedDaemonSets: [ds], sortedDaemonSetsLength: 1 })))],
    ]
    for (const [kind, html] of tables) {
      const hidden = [...html.matchAll(/<th class="([^"]*)"><span class="sr-only">([^<]*)<\/span><\/th>/g)]
      expect(hidden.map((m) => m[2]), kind).toEqual([en.workloadActions.column])
      expect(html.split('sr-only').length - 1, kind).toBe(1)
      expect(hidden[0][1].split(/\s+/), kind).toContain('relative')
    }
  })

  it('an open row menu closes on a scroll of the page or of a box that holds its button, not on a scroll elsewhere', () => {
    const button = { name: 'button' } as unknown as Node
    const holds = (...inside: unknown[]) => ({ contains: (n: unknown) => inside.includes(n) }) as unknown as EventTarget
    expect(scrollMovesButton(holds(button), button), 'the page or the list\'s scroll box').toBe(true)
    expect(scrollMovesButton(holds({ name: 'a sidebar link' }), button), 'the sidebar keeping its entry in view').toBe(false)
    expect(scrollMovesButton(holds(), button), 'the menu\'s own list').toBe(false)
    expect(scrollMovesButton({} as EventTarget, button), 'a target that is not a node (the window)').toBe(false)
    expect(scrollMovesButton(null, button)).toBe(false)
    expect(scrollMovesButton(holds(button), null), 'no button any more').toBe(false)
    expect(scrollMovesButton(holds(), { isConnected: false } as Node), 'a button drawn again, the menu left where the old one was').toBe(true)
  })

  it('Escape in an open row menu, on an item or its button, closes it and focuses the button; every key stays out of the row', () => {
    const calls: string[] = []
    const press = (key: string, open: boolean) => {
      calls.length = 0
      rowMenuKey({ key, stopPropagation: () => calls.push('stop'), preventDefault: () => calls.push('prevent') }, open, () => calls.push('close'), () => calls.push('focus button'))
      return [...calls]
    }
    expect(press('Escape', true)).toEqual(['stop', 'prevent', 'close', 'focus button'])
    expect(press('Escape', false)).toEqual(['stop'])
    for (const key of ['ArrowDown', 'Enter', 'Tab', 'a']) expect(press(key, true), key).toEqual(['stop'])
  })
})

describe('the words', () => {
  it('every English entry of the buttons has a Korean one with the same placeholders', () => {
    const leaves = (o: unknown, p = ''): [string, string][] => (o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k)) : [[p, String(o)]])
    const names = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',')
    const koAt = Object.fromEntries(leaves(ko.workloadActions))
    for (const [key, text] of leaves(en.workloadActions)) {
      expect(koAt[key], key).toBeDefined()
      expect(names(koAt[key] ?? ''), key).toBe(names(text))
    }
    expect(Object.keys(koAt).sort()).toEqual(leaves(en.workloadActions).map(([k]) => k).sort())
  })
})
