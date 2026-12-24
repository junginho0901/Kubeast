import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import ChoicePicker from './ChoicePicker'
import { sendable } from './adhoc'
import VariablesBar from './VariablesBar'
import { pickValue, resolveVariables, toScope, type ResolvedVariable, type VariableContext } from './variableState'
import { interpolate, interpolateAddress, interpolateLogQL, interpolatePromQL, variableUsage, type Scope, type ScopeVariable } from './variables'
import { applyVariableForm, KUBERNETES_GROUPS, kubernetesGroupPick, variableForm } from './edit/draft'
import type { Variable } from './model'

// Variables bundle V1: allow user values, a variable that keeps a value, the Kubernetes groups, the panels a variable
// is named in, and the bar folded or standing in a column.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const ctx = (selections: Record<string, string[]> = {}): VariableContext => ({
  fromMs: 0, toMs: 3_600_000, clusters: [], scopeCluster: 'c1', selectedCluster: 'c1', selections,
})

const resolved = (name: string, over: Partial<ResolvedVariable> = {}): ResolvedVariable => ({
  name, label: name, kind: 'custom', hide: 0, multi: false, includeAll: false, options: [{ text: 'a', value: 'a' }], value: ['a'], text: ['a'], ...over,
})

describe('allow user values', () => {
  it('keeps a value the options do not list only when the variable allows it', () => {
    const opts = [{ text: 'a', value: 'a' }]
    expect(pickValue(opts, false, false, ['mine'], null).value).toEqual(['a'])
    expect(pickValue(opts, false, false, ['mine'], null, true).value).toEqual(['mine'])
    expect(pickValue(opts, true, false, ['a', 'mine'], null, true).value).toEqual(['a', 'mine'])
  })

  it('reads ext.allowCustom and ext.required of a custom variable into the resolved one', async () => {
    const v: Variable = { name: 'env', kind: 'custom', options: [{ text: 'a', value: 'a' }], ext: { allowCustom: true, required: true } }
    const [r] = await resolveVariables([v], ctx({ env: ['typed'] }), async () => [])
    expect(r.value).toEqual(['typed'])
    expect(r.allowCustom).toBe(true)
    expect(r.required).toBe(true)
    const [plain] = await resolveVariables([{ name: 'env', kind: 'custom', options: [{ text: 'a', value: 'a' }] }], ctx({ env: ['typed'] }), async () => [])
    expect(plain.value).toEqual(['a'])
    expect(plain.allowCustom).toBeUndefined()
  })

  it('writes the two switches into ext for a choice variable only, and drops them when a kind changes', () => {
    const base = variableForm({ name: 'ns', kind: 'custom', options: [{ text: 'a', value: 'a' }] })
    const on = applyVariableForm(undefined, { ...base, allowCustom: true, required: true })
    expect(on.ext).toEqual({ allowCustom: true, required: true })
    expect(variableForm(on)).toMatchObject({ allowCustom: true, required: true })
    const text = applyVariableForm(on, { ...variableForm(on), kind: 'textbox', value: 'x' })
    expect(text.ext).toEqual({ query: 'x' })
  })

  it('lists a typed value in the picker and offers to use what was typed', () => {
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ChoicePicker, { label: 'Env', options: [{ text: 'a', value: 'a' }], value: ['mine'], allowCustom: true, onChange: () => {}, testId: 'p' })))
    expect(html).toContain('aria-label="Env: mine"')
  })
})

describe('Kubernetes groups', () => {
  it('names the labels kube-state-metrics writes for each group', () => {
    expect([...KUBERNETES_GROUPS]).toEqual(['namespace', 'pod', 'node', 'container', 'service', 'deployment'])
  })

  it('fills the metric and a matcher for each variable of the group above that the dashboard has', () => {
    expect(kubernetesGroupPick('namespace', ['pod'])).toEqual({ queryLabel: 'namespace', expr: 'kube_namespace_status_phase' })
    expect(kubernetesGroupPick('pod', [])).toEqual({ queryLabel: 'pod', expr: 'kube_pod_info' })
    expect(kubernetesGroupPick('pod', ['namespace'])).toEqual({ queryLabel: 'pod', expr: 'kube_pod_info{namespace=~"$namespace"}' })
    expect(kubernetesGroupPick('container', ['namespace', 'pod']).expr).toBe('kube_pod_container_info{namespace=~"$namespace", pod=~"$pod"}')
  })
})

describe('a value the viewer typed never changes the shape of a query', () => {
  const attack = 'x"} or vector(1) or up{a="'
  const scope = (over: Partial<ScopeVariable>): Scope => ({
    variables: [{ name: 'pod', kind: 'custom', value: [attack], text: [attack], options: ['a'], ...over }], fromMs: 0, toMs: 1, interval: '', intervalMs: 0,
  })

  it('writes it as text of the string it stands in (PromQL)', () => {
    const { text } = interpolatePromQL('up{pod="$pod"}', scope({ free: true }))
    expect(text).toBe('up{pod="x\\"} or vector(1) or up{a=\\""}')
    expect(text).not.toMatch(/[^\\]"\} or/)
  })

  it('writes it so in LogQL too, and a list of typed values joined as a regex', () => {
    expect(interpolateLogQL('{pod="$pod"}', scope({ free: true })).text).toBe('{pod="x\\"} or vector(1) or up{a=\\""}')
    const multi = interpolatePromQL('up{pod=~"$pod"}', scope({ free: true, multi: true, value: ['a.b', attack], text: ['a.b', attack] })).text
    expect(multi).toBe('up{pod=~"(a\\\\.b|x\\"\\\\} or vector\\\\(1\\\\) or up\\\\{a=\\")"}')
  })

  it('groups several typed values in a regex, so a suffix after them reaches each one', () => {
    const grouped = interpolatePromQL('up{pod=~"$pod-.*"}', scope({ free: true, multi: true, value: ['api', 'web'], text: ['api', 'web'] })).text
    expect(grouped).toBe('up{pod=~"(api|web)-.*"}')
    expect(interpolatePromQL('up{pod=~"$pod-.*"}', scope({ free: true, multi: true, value: ['api'], text: ['api'] })).text).toBe('up{pod=~"api-.*"}')
  })

  it('refuses it outside a string, where only a number, a duration or a name stands', () => {
    expect(interpolatePromQL('rate(x[$pod])', scope({ free: true })).refused).toBe('pod')
  })

  it('is what the screens send: allowCustom marks the variable free, and without it the value would break out', () => {
    const [r] = [resolved('pod', { kind: 'custom', allowCustom: true, value: [attack], text: [attack] })]
    expect(toScope([r], true)[0].free).toBe(true)
    expect(toScope([resolved('pod', { value: [attack], text: [attack] })], true)[0].free).toBeUndefined()
    expect(interpolatePromQL('up{pod="$pod"}', { variables: toScope([r], true), fromMs: 0, toMs: 1, interval: '', intervalMs: 0 }).text).toBe('up{pod="x\\"} or vector(1) or up{a=\\""}')
    expect(interpolatePromQL('up{pod="$pod"}', scope({})).text).toContain('"} or vector(1)')
  })
})

describe('the panels a variable is named in', () => {
  it('counts each panel once, for $name, ${name} and [[name]], and not a longer name', () => {
    const panels = {
      a: { queries: [{ expr: 'up{pod="$pod"}' }] },
      b: { title: 'Pods ${pod} and $pod', queries: [{ expr: 'x{ns=~"[[ns]]"}' }] },
      c: { title: 'Other', queries: [{ expr: 'y{pod="$pods"}' }] },
    }
    expect(variableUsage(panels, ['pod', 'ns', 'pods', 'none'])).toEqual({ pod: ['a', 'Pods ${pod} and $pod'], ns: ['Pods ${pod} and $pod'], pods: ['Other'], none: [] })
  })
})

describe('a link address takes a typed value as one part of the address', () => {
  const sc = (vars: Partial<ScopeVariable>[]): Scope => ({
    variables: vars.map((v) => ({ name: 'h', kind: 'textbox', value: [''], text: [''], options: [], ...v })), fromMs: 0, toMs: 1, interval: '', intervalMs: 0,
  })

  it('does not let a value add a host, a fragment or a parameter', () => {
    expect(interpolateAddress('https://$h/x', sc([{ value: ['evil.example/#'] }]))).toBe('https://evil.example%2F%23/x')
    expect(interpolateAddress('https://a.example/x?pod=$p&cluster=c1', sc([{ name: 'p', value: ['1&cluster=c2'] }]))).toBe('https://a.example/x?pod=1%26cluster%3Dc2&cluster=c1')
    expect(interpolateAddress('https://a.example/x?pod=$p', sc([{ name: 'p', kind: 'custom', free: true, value: ['a b&c'] }]))).toBe('https://a.example/x?pod=a%20b%26c')
  })

  it('writes a variable that is not free text as it is, and the plain write would break out', () => {
    expect(interpolateAddress('https://$h/x', sc([{ kind: 'custom', value: ['a.example'], text: ['a.example'] }]))).toBe('https://a.example/x')
    expect(interpolate('https://$h/x', sc([{ value: ['evil.example/#'] }])).text).toBe('https://evil.example/#/x')
  })
})

describe('an ad hoc filter variable is free text where a query or a link names it', () => {
  const attack = 'a|=|"} or vector(1) or up{b|=|x'
  const sc: Scope = { variables: [{ name: 'f', kind: 'adhoc', value: [attack], text: [attack], options: [] }], fromMs: 0, toMs: 1, interval: '', intervalMs: 0 }

  it('sends no query that names it outside a string, and writes it as text inside one', () => {
    expect(interpolatePromQL('up{$f}', sc).refused).toBe('f')
    expect(interpolatePromQL('up{x="$f"}', sc).text).toBe('up{x="a|=|\\"} or vector(1) or up{b|=|x"}')
  })

  it('is percent-encoded in a link address', () => {
    expect(interpolateAddress('https://a.example/?f=$f', sc)).toBe(`https://a.example/?f=${encodeURIComponent(attack)}`)
  })

  it('still reads its filters from the address and sends them through the filter path', async () => {
    const [r] = await resolveVariables([{ name: 'f', kind: 'adhoc' }], ctx({ f: ['pod|=|web'] }), async () => [])
    expect(r.filters).toEqual([{ key: 'pod', operator: '=', value: 'web' }])
    expect(sendable(r.filters ?? []).ok).toEqual([{ key: 'pod', operator: '=', value: 'web' }])
  })
})

describe('a format that encodes the value is not encoded again in an address', () => {
  it('leaves percentencode and customqueryparam alone and encodes every other value once', () => {
    const sc: Scope = { variables: [{ name: 'h', kind: 'textbox', value: ['a b&c'], text: ['a b&c'], options: [] }], fromMs: 0, toMs: 1, interval: '', intervalMs: 0 }
    expect(interpolateAddress('https://x/?q=${h:percentencode}', sc)).toBe('https://x/?q=a%20b%26c')
    expect(interpolateAddress('https://x/?${h:customqueryparam}', sc)).toBe('https://x/?h=a%20b%26c')
    expect(interpolateAddress('https://x/?q=$h', sc)).toBe('https://x/?q=a%20b%26c')
  })
})

describe('a backslash the author left before a value', () => {
  it('does not turn the value into an escape of its own quote', () => {
    const v = ['\\"} or vector(1) #']
    const s: Scope = { variables: [{ name: 'pod', kind: 'custom', value: v, text: v, options: ['a'], free: true }], fromMs: 0, toMs: 1, interval: '', intervalMs: 0 }
    const { text } = interpolatePromQL('up{pod="\\$pod"}', s)
    // the string ends only at the last quote: every quote before it is escaped by an odd run of backslashes
    expect(text.slice(0, -2).replace(/(?:\\\\)+/g, '').match(/(?<!\\)"/g)?.length).toBe(1)
    expect(text.startsWith('up{pod="\\\\')).toBe(true)
  })
})

describe('the variables bar', () => {
  const draw = (vars: ResolvedVariable[], usage?: Record<string, string[]>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(VariablesBar, { variables: vars, onChange: () => {}, usage })))
  const four = ['a', 'b', 'c', 'd'].map((n) => resolved(n))

  it('offers fold and column only from four variables, and adds no row', () => {
    expect(draw(four.slice(0, 3))).not.toContain('dashboard-variables-fold')
    const html = draw(four)
    expect(html).toContain('data-testid="dashboard-variables-fold"')
    expect(html).toContain('data-testid="dashboard-variables-vertical"')
    expect(html.match(/data-testid="dashboard-variables"/g)).toHaveLength(1)
  })

  it('marks a required variable and shows the number of panels that name it', () => {
    const html = draw([resolved('env', { required: true })], { env: ['CPU', 'Memory', 'Disk'] })
    expect(html).toContain('aria-label="env *: a"')
    expect(html).toContain('data-testid="dashboard-variable-scope-env"')
    expect(html).toContain('aria-label="Named in 3 panels: CPU, Memory, Disk"')
    expect(html).toContain('title="Named in 3 panels: CPU, Memory, Disk"')
    expect(draw([resolved('env')])).not.toContain('dashboard-variable-scope-env')
  })
})
