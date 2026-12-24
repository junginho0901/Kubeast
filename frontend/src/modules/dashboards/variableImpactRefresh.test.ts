import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import { refreshState } from './refreshState'
import RefreshControls from './RefreshControls'
import { tagLimitIssue } from './edit/formText'
import { renameUses, variableUses, type DocParts } from './edit/variableImpact'
import type { Panel, Variable } from './model'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const panels: Record<string, Panel> = {
  cpu: { title: 'CPU of $pod', description: 'Pods: ${pod}', kind: 'timeseries', queries: [{ refId: 'A', expr: 'sum(rate(x{pod="$pod"}[5m])) by (${pod})', legend: '{{pod}} [[pod]]' }, { refId: 'B', expr: 'up{podname="$podname"}' }], repeat: { variable: 'pod' }, show: { conditions: [{ kind: 'variable', variable: 'pod', operator: 'equals', value: 'a' }] } },
  note: { kind: 'text', title: 'Notes', options: { content: 'See $pod' } },
  lib: { kind: 'timeseries', title: 'Linked $pod', queries: [{ refId: 'A', expr: 'up{pod="$pod"}' }], libraryPanel: { id: '11111111-1111-1111-1111-111111111111' } },
}
const variables: Variable[] = [
  { name: 'pod', kind: 'custom' },
  { name: 'container', kind: 'query', query: { fn: 'label_values', expr: 'up{pod="$pod"}', label: 'container' }, regex: '/$pod-.*/', allValue: '$podname' },
]
const parts: DocParts = {
  panels,
  variables,
  links: [{ title: 'Logs of $pod', url: 'https://x/?p=$pod' }, { title: 'Home', url: 'https://x/' }],
  layout: { rows: [{ title: 'Row $pod', y: 0, repeat: 'pod', show: { conditions: [{ kind: 'variable', variable: 'pod' }] }, variables: [{ name: 'inner', kind: 'query', query: { fn: 'label_values', expr: 'up{pod="$pod"}' } }] }] },
}

describe('where a variable is read', () => {
  it('lists panels, rows, links and variables, and not a longer name', () => {
    const ids = variableUses('pod', parts).map((u) => u.id)
    expect(ids).toEqual([
      'q:cpu:0:expr', 'q:cpu:0:legend', 't:cpu', 'd:cpu', 'r:cpu', 's:cpu:0',
      'lib:lib',
      'c:note',
      'rt:0', 'rr:0', 'rs:0:0', 'sv:0:0:expr',
      'l:0:title', 'l:0:url',
      'v:container:expr', 'v:container:regex',
    ])
  })
  it('lists nothing for a name no one reads', () => {
    expect(variableUses('unused', parts)).toEqual([])
  })
  it('puts a linked library panel as one use that is not rewritten and not ticked', () => {
    const lib = variableUses('pod', parts).find((u) => u.id === 'lib:lib')
    expect(lib?.mode).toBe('library')
    expect(variableUses('pod', parts).filter((u) => u.id.includes(':lib:') || u.id === 't:lib')).toEqual([])
  })
})

describe('a rename rewrites the places chosen and the required ones', () => {
  const uses = variableUses('pod', parts)
  it('rewrites a ticked use in every form, always the required ones, and never a library panel', () => {
    const before = JSON.stringify(parts)
    const out = renameUses(uses, new Set(['q:cpu:0:expr', 'q:cpu:0:legend', 'c:note', 'l:0:url', 'v:container:expr', 'sv:0:0:expr']), 'pod', 'workload', parts)
    expect(out.panels.cpu.queries?.[0].expr).toBe('sum(rate(x{pod="$workload"}[5m])) by (${workload})')
    expect(out.panels.cpu.queries?.[0].legend).toBe('{{pod}} [[workload]]')
    expect(out.panels.cpu.queries?.[1].expr).toBe('up{podname="$podname"}')
    expect(out.panels.cpu.title).toBe('CPU of $pod')
    expect(out.panels.cpu.repeat?.variable).toBe('workload')
    expect(out.panels.cpu.show?.conditions[0].variable).toBe('workload')
    expect(out.panels.note.options?.content).toBe('See $workload')
    expect(out.layout.rows?.[0].repeat).toBe('workload')
    expect(out.layout.rows?.[0].show?.conditions[0].variable).toBe('workload')
    expect(out.layout.rows?.[0].title).toBe('Row $pod')
    expect(out.layout.rows?.[0].variables?.[0].query?.expr).toBe('up{pod="$workload"}')
    expect(out.links?.[0].title).toBe('Logs of $pod')
    expect(out.links?.[0].url).toBe('https://x/?p=$workload')
    expect(out.variables[1].query?.expr).toBe('up{pod="$workload"}')
    expect(out.variables[1].regex).toBe('/$pod-.*/')
    // the linked library panel keeps its own text: a save sends the link only
    expect(out.panels.lib).toEqual(panels.lib)
    expect(JSON.stringify(parts)).toBe(before)
  })
  it('rewrites nothing of a library panel even when everything is ticked', () => {
    const out = renameUses(uses, new Set(uses.map((u) => u.id)), 'pod', 'workload', parts)
    expect(out.panels.lib.queries?.[0].expr).toBe('up{pod="$pod"}')
    expect(out.panels.lib.title).toBe('Linked $pod')
  })
})

describe('the refresh state dot', () => {
  const base = { refresh: '30s', paused: false, busy: false, failures: 0 }
  it('follows the failures in a row, the pause and the reads on their way', () => {
    expect(refreshState({ ...base, refresh: '' })).toBe('off')
    expect(refreshState({ ...base, paused: true, failures: 3 })).toBe('paused')
    expect(refreshState(base)).toBe('ok')
    expect(refreshState({ ...base, busy: true })).toBe('fetching')
    expect(refreshState({ ...base, failures: 1 })).toBe('delayed')
    expect(refreshState({ ...base, failures: 2, busy: true })).toBe('error')
  })
  const draw = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(RefreshControls, { refresh: '30s', paused: false, onRefresh: () => {}, onPause: () => {}, onNow: () => {}, ...props })))
  it('is drawn beside the interval with its state, and not when refresh is off or paused', () => {
    expect(draw({ failures: 1 })).toContain('data-state="delayed"')
    expect(draw({ failures: 2 })).toContain('data-state="error"')
    expect(draw({ failures: 0, updatedAtMs: 1 })).toContain('data-state="ok"')
    expect(draw({ failures: 0, refresh: '' })).not.toContain('dashboard-refresh-state')
    expect(draw({ failures: 0, paused: true })).not.toContain('dashboard-refresh-state')
  })
  it('is not drawn by a page that passes no read outcome (a green dot would claim reads nobody watched)', () => {
    expect(draw({})).not.toContain('dashboard-refresh-state')
  })
})

describe('the tag limits of the settings tab', () => {
  it('say which limit a text of tags is over', () => {
    expect(tagLimitIssue('a, b')).toBeUndefined()
    expect(tagLimitIssue(Array.from({ length: 20 }, (_, i) => `t${i}`).join(','))).toBeUndefined()
    expect(tagLimitIssue(Array.from({ length: 21 }, (_, i) => `t${i}`).join(','))).toBe('tooMany')
    expect(tagLimitIssue('a'.repeat(50))).toBeUndefined()
    expect(tagLimitIssue('a'.repeat(51))).toBe('tooLong')
  })
})
