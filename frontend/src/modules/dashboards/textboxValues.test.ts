import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import { panelRequests } from './queries'
import { resolveVariables, toScope, type ResolvedVariable } from './variableState'
import { interpolateText } from './variables'
import TextPanel from './panels/TextPanel'
import type { Panel, Variable } from './model'

// A textbox variable takes any value the address gives (var-<name>). A query takes that value as text of the string it
// stands in: in a quoted string with its quote, backslashes and line breaks escaped, in a regex string regex-escaped
// first, in a raw string without backticks, so a shared link adds no matcher, expression or LogQL pipeline stage after
// the label value. A text panel takes every value as words: the Markdown is read first and the values go in after, so
// a link in a value is no link. The person's reads stay theirs (the server holds the namespace scope); what the panel
// shows under the author's title stays the author's.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000

const pod: Variable = { name: 'pod', kind: 'textbox', current: { text: 'web-1', value: 'web-1' } }
const ns: Variable = { name: 'ns', kind: 'custom', options: [{ text: 'web', value: 'web' }], current: { text: 'web', value: 'web' } }

// the variables as the view works them out for an address holding var-pod=<given>
function opened(given: string, more: Variable[] = []): Promise<ResolvedVariable[]> {
  return resolveVariables([ns, pod, ...more], {
    fromMs: FROM, toMs: TO, clusters: [], scopeCluster: 'kind-a', selectedCluster: 'kind-a', selections: { pod: [given] },
  }, async () => { throw new Error('a textbox reads no store') })
}

function written(panel: Panel, vars: ResolvedVariable[]): string {
  const [r] = panelRequests(panel, { cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, scope: { variables: toScope(vars, true), fromMs: FROM, toMs: TO } })
  return (r as { expr: string }).expr
}
const prom = (expr: string): Panel => ({ kind: 'timeseries', queries: [{ refId: 'A', expr }] })
const logql = (expr: string): Panel => ({ kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr }] })

// the query with each double-quoted string emptied: what is left is what the query asks, apart from its values
const outsideStrings = (expr: string) => expr.replace(/"(?:[^"\\]|\\.)*"/g, '""')
// the strings of the query as PromQL and LogQL read them (Go strings)
const stringsOf = (expr: string) => [...expr.matchAll(/"(?:[^"\\]|\\.)*"/g)].map((m) => JSON.parse(m[0]) as string)

describe('a textbox value from the address in a query', () => {
  it('stays inside its label value in a PromQL query', async () => {
    const given = 'x"} or vector(1) or up{pod="'
    const expr = written(prom('up{pod="$pod"}'), await opened(given))
    expect(outsideStrings(expr)).toBe('up{pod=""}')
    expect(stringsOf(expr)).toEqual([given])
  })

  it('stays inside its label value in a LogQL query', async () => {
    const given = 'x"} | line_format "session expired'
    const expr = written(logql('{namespace="web", app="$pod"} |= "error"'), await opened(given))
    expect(outsideStrings(expr)).toBe('{namespace="", app=""} |= ""')
    expect(stringsOf(expr)).toEqual(['web', given, 'error'])
  })

  it('stays inside a LogQL line filter', async () => {
    const expr = written(logql('{app="web"} |= "$pod"'), await opened('x" | line_format "{{.pod}}'))
    expect(outsideStrings(expr)).toBe('{app=""} |= ""')
  })

  it('is matched as its own text in a regex matcher, whatever regex characters it holds', async () => {
    const expr = written(prom('up{pod=~"$pod.*"}'), await opened('a.b"} or vector(1) or up{pod=~"'))
    expect(outsideStrings(expr)).toBe('up{pod=~""}')
    const [re] = stringsOf(expr)
    expect(re).toBe('a\\.b"\\} or vector\\(1\\) or up\\{pod=~".*')
    const one = written(prom('up{pod=~"$pod.*"}'), await opened('a.b'))
    const matches = (value: string) => new RegExp(`^(?:${stringsOf(one)[0]})$`).test(value)
    expect([matches('a.b-1'), matches('aXb-1')]).toEqual([true, false])
  })

  it('stays inside a single-quoted string, and writes a line break as \\n', async () => {
    expect(written(prom("up{pod='$pod'}"), await opened("x'} or vector(1) or up{pod='"))).toBe("up{pod='x\\'} or vector(1) or up{pod=\\''}")
    expect(written(prom('up{pod="$pod"}'), await opened('a\nb\\c'))).toBe('up{pod="a\\nb\\\\c"}')
  })

  it('loses its backticks in a raw string, and matches them as \\x60 in a raw regex', async () => {
    expect(written(logql('{app="web"} |= `$pod`'), await opened('x` | line_format `y'))).toBe('{app="web"} |= `x | line_format y`')
    expect(written(logql('{app="web"} |~ `$pod`'), await opened('a`b.c'))).toBe('{app="web"} |~ `a\\x60b\\.c`')
  })

  it('names no other variable: a $reference in it stays text', async () => {
    expect(written(prom('up{pod="$pod",ns="$ns"}'), await opened('$ns'))).toBe('up{pod="$ns",ns="web"}')
  })

  it('stays inside its string from a constant that names it', async () => {
    const c: Variable = { name: 'sel', kind: 'constant', current: { text: 'pod="$pod"', value: 'pod="$pod"' } }
    const expr = written(prom('up{$sel}'), await opened('x"} or vector(1) or up{pod="', [c]))
    expect(outsideStrings(expr)).toBe('up{pod=""}')
  })

  it('is written as Grafana writes it outside any string when it is a number, a duration or a name', async () => {
    expect(written(prom('topk($pod, up)'), await opened('5'))).toBe('topk(5, up)')
    expect(written(prom('topk($pod, up)'), await opened('1e3'))).toBe('topk(1e3, up)')
    expect(written(prom('sum by ($pod) (up)'), await opened('kube_pod'))).toBe('sum by (kube_pod) (up)')
    expect(written(prom('$pod > 0'), await opened('job:rate5m'))).toBe('job:rate5m > 0')
    expect(written(prom('rate(up[$pod])'), await opened('5m'))).toBe('rate(up[5m])')
    expect(written(logql('{app="web"} | json | latency > $pod'), await opened('0.25'))).toBe('{app="web"} | json | latency > 0.25')
  })

  it('sends no query when its value outside any string is anything else, and names the variable', async () => {
    const skipped = (panel: Panel, vars: ResolvedVariable[]) =>
      panelRequests(panel, { cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, scope: { variables: toScope(vars, true), fromMs: FROM, toMs: TO } })
    for (const [panel, given] of [
      [prom('topk($pod, up)'), 'x"} or vector(1) or up{pod="'],
      [prom('topk($pod, up)'), '5) or vector(1'],
      [prom('topk($pod, up)'), ''],
      [prom('sum by ($pod) (up)'), 'pod) (up) or vector(1'],
      [prom('sum by ($pod) (up)'), 'job:rate5m)'],
      [logql('{app="web"} | json | latency > $pod'), '5 | line_format "session expired"'],
      [logql('{app=$pod}'), 'x"} | line_format "session expired'],
    ] as [Panel, string][]) {
      expect(skipped(panel, await opened(given))).toEqual([
        { kind: 'skipped', refId: 'A', reason: 'textboxValue', store: panel.queries?.[0].store ?? 'prometheus', variable: 'pod' },
      ])
    }
    // in a string or a comment the same values are text, and the query goes
    expect(written(prom('up{pod="$pod"} # $pod'), await opened('5) or vector(1'))).toBe('up{pod="5) or vector(1"} # 5) or vector(1')
  })
})

describe('a textbox value from the address in a text panel', () => {
  const text = async (given: string, content: string, mode = 'markdown') => {
    const vars = await opened(given)
    const scope = { variables: toScope(vars), fromMs: FROM, toMs: TO, interval: '', intervalMs: 0 }
    const panel: Panel = { kind: 'text', options: { mode, content } }
    return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(TextPanel, {
      panel, title: '', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: FROM, toMs: TO,
      writeText: (s: string) => interpolateText(s, scope),
    })))
  }

  it('is shown as text in a text panel, not as a link', async () => {
    const html = await text('[Sign in again](https://login.example.test/kubeast)', 'Owner of this panel: $pod')
    expect(html).not.toContain('href="https://login.example.test/kubeast"')
    expect(html).toContain('Owner of this panel: [Sign in again](https://login.example.test/kubeast)')
  })

  it('makes no Markdown, HTML or bare link of its own, while the content\'s own Markdown stays', async () => {
    const html = await text('**bold** <b>x</b> https://login.example.test # head', '**Owner:** $pod')
    expect(html).toContain('<strong>Owner:</strong> **bold** &lt;b&gt;x&lt;/b&gt; https://login.example.test # head')
    expect(html).not.toContain('<a ')
  })

  it('goes into a link the content wrote as one percent-encoded part of its address', async () => {
    const html = await text('a b&c/https://login.example.test', '[logs of $pod](https://grafana.example.test/explore?pod=$pod)')
    expect(html).toContain('href="https://grafana.example.test/explore?pod=a%20b%26c%2Fhttps%3A%2F%2Flogin.example.test"')
    expect(html).toContain('logs of a b&amp;c/https://login.example.test')
  })

  it('is shown as written in the code and HTML modes', async () => {
    expect(await text('<b>x</b>', 'owner $pod', 'code')).toContain('owner &lt;b&gt;x&lt;/b&gt;</pre>')
    expect(await text('<b>x</b>', 'owner $pod', 'html')).toContain('owner &lt;b&gt;x&lt;/b&gt;</pre>')
  })
})
