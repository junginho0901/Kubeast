import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import podInfo from './PodInfo.tsx?raw'
import workloadInfo from './WorkloadInfo.tsx?raw'
import { client } from '@/services/api/client'
import { workloadsApi } from '@/services/api/workloads'
import ServiceContextSection from './ServiceContextSection'
import { annotationSnippet } from './serviceContextText'

const state = vi.hoisted(() => ({
  on: true,
  data: undefined as unknown,
  error: null as unknown,
  options: undefined as any,
  layer: null as any,
  asked: [] as unknown[][],
  keys: undefined as Record<string, string> | undefined,
}))

vi.mock('@tanstack/react-query', async (actual) => ({
  ...(await actual<typeof import('@tanstack/react-query')>()),
  useQuery: (options: unknown) => {
    state.options = options
    return { data: state.data, error: state.error }
  },
}))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: state.on ? { serviceKnowledge: { enabled: true, keys: state.keys } } : {} }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (layer: unknown) => { state.layer = layer } }))
vi.mock('@/services/api', () => ({ api: { getServiceContext: (...args: unknown[]) => { state.asked.push(args); return Promise.resolve({ found: false }) } } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
beforeEach(() => {
  Object.assign(state, { on: true, data: undefined, error: null, options: undefined, layer: null, asked: [], keys: undefined })
  void i18n.changeLanguage('en')
})

const draw = (kind = 'Deployment', held: { annotations?: Record<string, string>; labels?: Record<string, string> } = {}) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ServiceContextSection, { kind, namespace: 'shop', name: 'web', ...held })))

const FULL = {
  found: true,
  owner: { value: 'payments', source: 'annotation' },
  tier: { value: '1', source: 'label' },
  lifecycle: { value: 'production', source: 'annotation' },
  runbook: { value: 'https://wiki.example.com/web?a=1&b=2', source: 'annotation' },
  slo: [{ name: 'availability', target: '99.9', window: '30d', source: 'pyrra', resource: 'web-slo' }],
  keys: { owner: 'team', tier: 'service.kubeast.io/tier' },
}

describe('the service context of a window', () => {
  it('names the workload the values are declared on where it is not the object of the window', () => {
    state.data = { ...FULL, target: { resource_type: 'deployments', namespace: 'shop', name: 'web' } }
    expect(draw('Pod')).toContain('Declared on Deployment web')
    expect(draw('ReplicaSet')).toContain('Declared on Deployment web')
    expect(draw('Deployment')).not.toContain('Declared on')
    void i18n.changeLanguage('ko')
    expect(draw('Pod')).toContain('Deployment web에 선언된 값')
  })

  it('asks and draws nothing while the feature is off, whatever is held', () => {
    state.on = false
    state.data = FULL
    expect(draw()).toBe('')
    expect(state.options.enabled).toBe(false)
    expect(state.layer).toBeNull()
  })

  it.each([['Deployment', 'deployments'], ['StatefulSet', 'statefulsets'], ['DaemonSet', 'daemonsets'], ['ReplicaSet', 'replicasets'], ['Job', 'jobs'], ['CronJob', 'cronjobs'], ['Pod', 'pods']])(
    'asks once for a %s, with the cluster and the signal that ends it, on no timer', async (kind, type) => {
      draw(kind)
      expect(state.options.enabled).toBe(true)
      expect(state.options.queryKey).toEqual(['cluster', 'service-context', 'c1', type, 'shop', 'web', '[]'])
      expect([state.options.staleTime, state.options.retry, state.options.refetchInterval]).toEqual([30_000, false, undefined])
      const signal = new AbortController().signal
      await state.options.queryFn({ signal })
      expect(state.asked).toEqual([[type, 'shop', 'web', 'c1', signal]])
    })

  it('names the object and the cluster of the window in the request', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: { found: false } })
    const signal = new AbortController().signal
    await workloadsApi.getServiceContext('pods', 'shop', 'web', 'c1', signal)
    await workloadsApi.getServiceContext('pods', 'shop', 'web')
    expect(get.mock.calls.map(([url, config]) => [url, config?.params, config?.signal])).toEqual([
      ['/cluster/service-context', { resource_type: 'pods', namespace: 'shop', resource_name: 'web', cluster: 'c1' }, signal],
      ['/cluster/service-context', { resource_type: 'pods', namespace: 'shop', resource_name: 'web' }, undefined],
    ])
    get.mockRestore()
  })

  it('asks nothing for a kind the server does not read', () => {
    draw('Service')
    expect(state.options.enabled).toBe(false)
  })

  it('asks again only when a value under a name the server reads changes', () => {
    state.keys = { owner: 'team', tier: 'service.kubeast.io/tier' }
    const keyOf = (annotations: Record<string, string>, labels: Record<string, string> = {}) => {
      draw('Deployment', { annotations, labels })
      return state.options.queryKey
    }
    const before = keyOf({ team: 'a', 'deployment.kubernetes.io/revision': '1' }, { app: 'web' })
    expect(keyOf({ team: 'a', 'deployment.kubernetes.io/revision': '2', note: 'x' }, { app: 'web', pod: 'y' })).toEqual(before)
    expect(keyOf({ team: 'b' })).not.toEqual(before)
    expect(keyOf({ team: 'a' }, { 'service.kubeast.io/tier': '1' })).not.toEqual(before)
  })

  it('ends the request of a window that closes before the answer', () => {
    draw()
    let signal: AbortSignal | undefined
    const observer = new QueryObserver(new QueryClient(), {
      ...state.options,
      queryFn: (context: { signal: AbortSignal }) => { signal = context.signal; return new Promise(() => undefined) },
    })
    const close = observer.subscribe(() => undefined)
    // the component's queryFn reads the signal, which is what lets the close cancel it
    expect(String(state.options.queryFn)).toContain('signal')
    void signal
    close()
    expect(signal?.aborted).toBe(true)
  })

  it('names the host of a runbook whose words are not the address they open', () => {
    state.data = { found: true, runbook: { value: 'https://wiki.example.com/web/a@b', source: 'annotation' }, keys: {} }
    const html = draw()
    expect(html).toContain('data-testid="link-host"')
    expect(html).toContain('(wiki.example.com)')
  })

  it('draws each fact with where it was declared, in order, and the runbook as a link', () => {
    state.data = FULL
    const html = draw()
    const at = ['Owner', 'Tier', 'Lifecycle', 'Runbook', 'SLO'].map((label) => html.indexOf(`>${label}<`))
    expect(at.every((i, n) => i > 0 && (n === 0 || i > at[n - 1]))).toBe(true)
    expect(html).toContain('payments')
    expect(html).toContain('from label')
    expect(html).toContain('from pyrra · web-slo')
    expect(html).toContain('availability · 99.9% / 30d')
    expect(html).toContain('href="https://wiki.example.com/web?a=1&amp;b=2"')
    expect(html).toContain('rel="noreferrer noopener"')
    // the words are the address itself, so no host is written after them
    expect(html).not.toContain('link-host')
    expect(html).toContain('Copy annotation snippet')
    expect(state.layer).toBeNull()
  })

  it("draws an author's markup, markdown and address as letters", () => {
    state.data = {
      found: true,
      owner: { value: '<img src=x onerror=alert(1)> [run](https://evil.test) a@b.test', source: 'annotation' },
      slo: [{ name: '<script>', target: '99', source: 'sloth', resource: '<b>r</b>' }],
      keys: {},
    }
    const html = draw()
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; [run](https://evil.test) a@b.test')
    expect(html).not.toMatch(/<img|<script|<b>|href=/i)
  })

  it.each(['javascript:alert(1)', 'data:text/html,x', '/admin', 'file:///etc/passwd'])('makes no link of a runbook %s', (value) => {
    state.data = { found: true, runbook: { value, source: 'annotation' }, keys: {} }
    expect(draw()).not.toContain('href=')
  })

  it('draws nothing when nothing was declared and everything was read', () => {
    state.data = { found: true, slo_unread: [], invalid: [], keys: { owner: 'team' } }
    expect(draw()).toBe('')
  })

  it('names a field whose value was refused, without the value', () => {
    state.data = { found: true, invalid: ['runbook', 'slo'], keys: {} }
    const html = draw()
    expect(html).toContain('>Runbook<')
    expect(html).toContain('>SLO<')
    expect(html.match(/Not a valid value, or it looks like a credential/g)).toHaveLength(2)
    expect(html).not.toContain('>Owner<')
  })

  it('says that the SLOs differ, are not all listed, or were not all read', () => {
    state.data = { ...FULL, slo_mismatch: true, slo_truncated: true, slo_unread: ['sloth', 'pyrra'] }
    const html = draw()
    expect(html).toContain('The annotation and the SLO resource differ')
    expect(html).toContain('Not every SLO is listed')
    expect(html).toContain('read the sloth, pyrra SLO resources')
  })

  it('keeps the screen names in English in Korean', () => {
    void i18n.changeLanguage('ko')
    state.data = FULL
    const html = draw()
    for (const name of ['Service context', 'Owner', 'Runbook', 'Copy annotation snippet']) expect(html).toContain(name)
    expect(html).toContain('출처: annotation')
  })

  it('says a failed read in its place and to the floating chat, with no value', () => {
    state.error = { response: { status: 403, data: { detail: 'deployments is forbidden' } } }
    const html = draw()
    expect(html).toContain('Could not read the service context')
    expect(html).toContain('role="alert"')
    // the server's own reason, on the screen and to the chat
    expect(html).toContain('deployments is forbidden')
    expect(state.layer.data.reason).toContain('deployments is forbidden')
    expect(state.layer.data.notice).toBe('service_context_failed')
    expect(state.layer.data.object).toEqual({ kind: 'Deployment', name: 'web', namespace: 'shop' })
  })

  it('copies the names to write with places for values, never the values', () => {
    const snippet = annotationSnippet(FULL.keys)
    expect(snippet).toBe('metadata:\n  annotations:\n    team: "<team>"\n    service.kubeast.io/tier: "<0|1|2|3>"')
    expect(snippet).not.toContain('payments')
    expect(annotationSnippet({})).toBe('')
  })

  it('is called by the workload and the pod window', () => {
    expect(workloadInfo).toContain('<ServiceContextSection kind={kind}')
    expect(podInfo).toContain('<ServiceContextSection kind="Pod"')
  })
})

describe('the service context when only the SLO resources could not be read', () => {
  it('says so instead of drawing nothing', () => {
    state.data = { found: false, slo_unread: ['pyrra'] }
    expect(draw()).toContain('Could not read the pyrra SLO resources')
  })
})

describe('the service context of a workload that declared nothing while its SLO resources could not be read', () => {
  // the server's answer: the target and the key names come with it whether anything was declared or not
  it('says only that they could not be read: no workload it is declared on, no snippet', () => {
    state.data = { found: true, target: { resource_type: 'deployments', namespace: 'shop', name: 'web' }, slo_mismatch: false, slo_truncated: false, slo_unread: ['sloth'], invalid: [], keys: { owner: 'service.kubeast.io/owner' } }
    const html = draw('Pod')
    expect(html).toContain('Could not read the sloth SLO resources')
    expect(html).not.toContain('Declared on')
    expect(html).not.toContain('service-context-copy')
  })
})
