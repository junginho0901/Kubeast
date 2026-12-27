import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { ClusterContext } from '@/contexts/ClusterContext'
import { exploreLinksOf, exploreLinksShown, EXPLORE_PERMISSION } from '@/utils/exploreLinks'
import { ChatExploreLinks, ExploreLinksOf } from './ChatExploreLinks'

// "Open in Explore" under an AI answer: drawn only while the dashboards module is on and the person may open Explore on
// the link's cluster, in a new window, from the address the server made. Reverting either check shows the link again.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const PATH = '/explore?store=prometheus&expr=up&kind=timeseries&from=1&to=2&cluster=kind-a'
const call = { function: 'prometheus_query', explore_links: [{ store: 'prometheus', query: 'up', path: PATH }] }

function draw(modules: string[] | undefined, perms: string[], toolCalls: unknown[] = [call], namespaces?: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': perms }, cluster_namespaces: namespaces ? { 'kind-a': namespaces } : undefined })
  qc.setQueryData(['cluster-features', 'kind-a'], modules ? { modules: { enabled: modules } } : {})
  return renderToStaticMarkup(
    createElement(MemoryRouter, null,
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(ChatExploreLinks, { toolCalls }))))))
}

describe('the links of a call', () => {
  it('are read from the call, only as an address of Explore on this console with its cluster', () => {
    expect(exploreLinksOf(call)).toEqual([{ store: 'prometheus', query: 'up', path: PATH, cluster: 'kind-a', namespace: '' }])
    for (const path of ['https://evil.example/explore?cluster=a', '//evil.example/explore?cluster=a', '/explore?store=x', '/other?cluster=a', '/explore?cluster=a\\..', 'javascript:alert(1)', '/explore/../admin?cluster=a']) {
      expect(exploreLinksOf({ explore_links: [{ store: 'prometheus', query: 'up', path }] }), path).toEqual([])
    }
    expect(exploreLinksOf({})).toEqual([])
    expect(exploreLinksOf(undefined)).toEqual([])
    expect(exploreLinksOf({ explore_links: 'x' })).toEqual([])
  })

  it('leaves out a link saved with a placeholder where a masked value was', () => {
    const item = { store: 'prometheus', query: 'up{owner="<EMAIL_1>"}', path: PATH }
    expect(exploreLinksOf({ explore_links: [item] })).toEqual([])
  })

  it('are shown while the module is on and the grant is on the cluster, and not otherwise', () => {
    const links = exploreLinksOf(call)
    const holds = (perm: string, cluster: string) => perm === EXPLORE_PERMISSION && cluster === 'kind-a'
    const whole = () => null
    expect(exploreLinksShown(links, { names: ['dashboards'], known: true }, holds, whole)).toHaveLength(1)
    expect(exploreLinksShown(links, { names: [], known: true }, holds, whole)).toEqual([])
    expect(exploreLinksShown(links, { names: ['dashboards'], known: false }, holds, whole)).toEqual([])
    expect(exploreLinksShown(links, { names: ['dashboards'], known: true }, () => false, whole)).toEqual([])
    expect(exploreLinksShown(links, { names: ['dashboards'], known: true }, (_p, c) => c === 'kind-b', whole)).toEqual([])
    // a grant limited to namespaces on the cluster: a metrics link cannot name a namespace, so the screen leaves it out as the server does
    expect(exploreLinksShown(links, { names: ['dashboards'], known: true }, holds, (c) => (c === 'kind-a' ? ['apps'] : null))).toEqual([])
    expect(exploreLinksShown(links, { names: ['dashboards'], known: true }, holds, (c) => (c === 'kind-b' ? ['apps'] : null))).toHaveLength(1)
  })

  const LOG_PATH = '/explore?store=loki&expr=%7Bapp%3D%22web%22%7D&kind=logs&from=1&to=2&cluster=kind-a&namespace=apps'
  const logCall = (namespace?: string, path = LOG_PATH) => ({ explore_links: [{ store: 'loki', query: '{app="web"}', path, ...(namespace === undefined ? {} : { namespace }) }] })
  const on = { names: ['dashboards'], known: true }
  const both = (perm: string, cluster: string) => cluster === 'kind-a' && (perm === EXPLORE_PERMISSION || perm === 'resource.pod.read')

  it('carry the namespace of a log read, which the address names too', () => {
    expect(exploreLinksOf(logCall('apps'))).toEqual([{ store: 'loki', query: '{app="web"}', path: LOG_PATH, cluster: 'kind-a', namespace: 'apps' }])
    // the address and the link say another namespace, one is missing, the name is no namespace, or a metrics link names one
    expect(exploreLinksOf(logCall('web'))).toEqual([])
    expect(exploreLinksOf(logCall())).toEqual([])
    expect(exploreLinksOf(logCall('Apps', LOG_PATH.replace('namespace=apps', 'namespace=Apps')))).toEqual([])
    expect(exploreLinksOf(logCall('', LOG_PATH))).toEqual([])
    expect(exploreLinksOf({ explore_links: [{ store: 'prometheus', query: 'up', path: PATH + '&namespace=apps', namespace: 'apps' }] })).toEqual([])
    expect(exploreLinksOf({ explore_links: [{ store: 'loki', query: 'x', path: LOG_PATH, namespace: 7 }] })).toEqual([])
  })

  it('of a log or trace read need pod read, and a limited grant gets those of its own namespaces', () => {
    const links = exploreLinksOf(logCall('apps'))
    expect(exploreLinksShown(links, on, both, () => null)).toHaveLength(1)
    expect(exploreLinksShown(links, on, (p, c) => both(p, c) && p !== 'resource.pod.read', () => null)).toEqual([])
    expect(exploreLinksShown(links, on, both, () => ['apps', 'web'])).toHaveLength(1)
    expect(exploreLinksShown(links, on, both, () => ['web'])).toEqual([])
    const noNamespace = exploreLinksOf({ explore_links: [{ store: 'loki', query: 'x', path: LOG_PATH.replace('&namespace=apps', '') }] })
    expect(exploreLinksShown(noNamespace, on, both, () => null)).toHaveLength(1)
    expect(exploreLinksShown(noNamespace, on, both, () => ['apps'])).toEqual([])
  })
})

const DASH_ID = '0b9c1f64-6d0a-4a56-9a7e-3a3a2f2f6a01'
const PANEL_PATH = `/dashboards/${DASH_ID}?viewPanel=p0`
const panelLink = { store: 'dashboard', query: 'up', cluster: 'kind-a', title: 'Web / Panel', path: PANEL_PATH }

describe('the stored panel links of a metrics call', () => {
  it('are read only as this console\'s dashboard page with a panel, and with a cluster', () => {
    const bad = [
      { ...panelLink, path: 'https://evil.example/dashboards/x' },
      { ...panelLink, path: `/dashboards/${DASH_ID}?viewPanel=p0&x=1` },
      { ...panelLink, path: `//evil.example/dashboards/${DASH_ID}?viewPanel=p0` },
      { ...panelLink, path: '/dashboards/not-an-id?viewPanel=p0' },
      { ...panelLink, cluster: '' },
      { ...panelLink, namespace: 'apps' },
    ]
    expect(exploreLinksOf({ explore_links: bad })).toEqual([])
    expect(exploreLinksOf({ explore_links: [panelLink] })).toHaveLength(1)
  })

  it('open the cluster they name, not another one', () => {
    const named = { ...panelLink, path: `${PANEL_PATH}&cluster=kind-a` }
    expect(exploreLinksOf({ explore_links: [named] })).toEqual([{ ...named, namespace: '' }])
    // saved before the address named one
    expect(exploreLinksOf({ explore_links: [panelLink] })).toEqual([{ ...named, namespace: '' }])
    expect(exploreLinksOf({ explore_links: [{ ...panelLink, path: `${PANEL_PATH}&cluster=kind-b` }] })).toEqual([])
  })

  it('are shown with the module on and the dashboard grant, and not to a grant limited to namespaces', () => {
    const links = exploreLinksOf({ explore_links: [panelLink] })
    const on = { names: ['dashboards'], known: true }
    const dash =(p: string) => p === EXPLORE_PERMISSION
    expect(exploreLinksShown(links, on, dash, () => null)).toHaveLength(1)
    expect(exploreLinksShown(links, { known: true, names: ['console'] }, dash, () => null)).toEqual([])
    expect(exploreLinksShown(links, on, () => false, () => null)).toEqual([])
    expect(exploreLinksShown(links, on, dash, () => ['apps'])).toEqual([])
  })

  it('draw as "Open dashboard panel" next to the Explore link, in a new window', () => {
    const html = draw(['console', 'dashboards'], [EXPLORE_PERMISSION], [{ ...call, explore_links: [...call.explore_links, panelLink] }])
    expect(html).toContain('Open dashboard panel')
    expect(html).toContain(`href="${PANEL_PATH}&amp;cluster=kind-a"`)
    expect(html).toContain('Open in Explore')
    expect(draw(['console'], [EXPLORE_PERMISSION], [{ ...call, explore_links: [panelLink] }])).not.toContain('Open dashboard panel')
  })
})

describe('the screen', () => {
  it('draws a link that opens a new window, with the module on and the grant', () => {
    const html = draw(['console', 'dashboards'], [EXPLORE_PERMISSION])
    expect(html).toContain('data-testid="explore-link"')
    expect(html).toContain(`href="${PATH.replace(/&/g, '&amp;')}"`)
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('Open in Explore')
  })

  it('draws none for an answer opened after the module was turned off', () => {
    for (const modules of [['console'], [], undefined]) {
      expect(draw(modules, [EXPLORE_PERMISSION])).not.toContain('<a ')
    }
  })

  it('draws none for a person who may not open Explore on that cluster', () => {
    expect(draw(['console', 'dashboards'], ['resource.prometheus.read'])).not.toContain('<a ')
    expect(draw(['console', 'dashboards'], [])).not.toContain('<a ')
  })

  it('draws none for a grant limited to namespaces on that cluster', () => {
    expect(draw(['console', 'dashboards'], [EXPLORE_PERMISSION], [call], ['apps'])).not.toContain('<a ')
    expect(draw(['console', 'dashboards'], [EXPLORE_PERMISSION], [call], [])).toContain('<a ')
  })

  it('draws nothing for calls without a link', () => {
    expect(draw(['dashboards'], [EXPLORE_PERMISSION], [{ function: 'issues' }, undefined])).toBe('')
  })

  it('an investigation call shows its link the same way', () => {
    const qc = new QueryClient()
    qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': [EXPLORE_PERMISSION] } })
    qc.setQueryData(['cluster-features', 'kind-a'], { modules: { enabled: ['dashboards'] } })
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client: qc },
        createElement(I18nextProvider, { i18n },
          createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } },
            createElement(ExploreLinksOf, { call, compact: true })))))
    expect(html).toContain('target="_blank"')
  })
})

describe('a stored panel link whose list was cut', () => {
  const panel = (name: string, more?: boolean) => ({ store: 'dashboard', query: 'up', cluster: 'kind-a', title: name, path: `/dashboards/${DASH_ID}?viewPanel=${name}&cluster=kind-a`, ...(more ? { more } : {}) })
  const words = en.aiChat.morePanels

  it('says that other panels may read the metric, once', () => {
    const html = draw(['dashboards'], [EXPLORE_PERMISSION], [{ function: 'prometheus_query', explore_links: [panel('a'), panel('b', true)] }])
    expect(html.split(words)).toHaveLength(2)
  })

  it('says nothing for a list that was whole', () => {
    expect(draw(['dashboards'], [EXPLORE_PERMISSION], [{ function: 'prometheus_query', explore_links: [panel('a')] }])).not.toContain(words)
  })
})
