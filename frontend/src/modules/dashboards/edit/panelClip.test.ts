import { describe, expect, it } from 'vitest'

import type { Panel } from '../model'
import { deletePreset, missingVariables, panelForPaste, PRESET_MAX, readPanelClip, readPresets, readStyle, savePreset, styleOf, withStyle, writePanelClip, writeStyle, type KV } from './panelClip'

const memory = (): KV => {
  const m = new Map<string, string>()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }
}

const source: Panel = {
  kind: 'stat',
  title: 'Errors',
  queries: [{ refId: 'A', expr: 'sum(rate(errors{namespace="$ns"}[5m]))' }],
  fieldDefaults: { unit: 'percent', decimals: 1, displayName: 'errors', thresholds: { mode: 'absolute', steps: [{ color: 'green' }, { value: 5, color: 'red' }] }, links: [{ title: 'l', url: 'https://x.test' }] },
  options: { graphMode: 'area', colorMode: 'value', content: 'words' },
}

describe('a panel look carried by hand', () => {
  it('copies the unit, thresholds and options, never the title, queries, name or links', () => {
    const style = styleOf(source)
    expect(style).toEqual({
      kind: 'stat',
      fieldDefaults: { unit: 'percent', decimals: 1, thresholds: { mode: 'absolute', steps: [{ color: 'green' }, { value: 5, color: 'red' }] } },
      options: { graphMode: 'area', colorMode: 'value' },
    })
    const target: Panel = { kind: 'stat', title: 'Latency', queries: [{ refId: 'A', expr: 'up' }], fieldDefaults: { unit: 'ms', displayName: 'p99' }, options: { graphMode: 'none', content: 'mine' } }
    const out = withStyle(target, style)
    expect(out.title).toBe('Latency')
    expect(out.queries).toEqual(target.queries)
    expect(out.fieldDefaults).toEqual({ ...style.fieldDefaults, displayName: 'p99' })
    expect(out.options).toEqual({ graphMode: 'area', colorMode: 'value', content: 'mine' })
    // the source and the target are not changed, and a copy shares nothing with them
    expect(target.fieldDefaults?.unit).toBe('ms')
    expect(style.fieldDefaults).not.toBe(source.fieldDefaults)
  })

  it('writes the options of another kind nowhere, the field defaults everywhere', () => {
    const out = withStyle({ kind: 'timeseries', title: 't', options: { legend: 'table' } }, styleOf(source))
    expect(out.options).toEqual({ legend: 'table' })
    expect(out.fieldDefaults?.unit).toBe('percent')
  })

  it('keeps the clipboard, the presets (named once, at most 20) and the copied panel in the browser store', () => {
    const store = memory()
    expect(readStyle(store)).toBeNull()
    expect(writeStyle(store, styleOf(source))).toBe(true)
    expect(readStyle(store)?.kind).toBe('stat')
    expect(savePreset(store, '  ', styleOf(source))).toEqual({ ok: false, why: 'name' })
    savePreset(store, 'red at five', styleOf(source))
    savePreset(store, 'red at five', { kind: 'stat', fieldDefaults: { unit: 'ms' } })
    expect(readPresets(store).map((p) => [p.name, p.style.fieldDefaults?.unit])).toEqual([['red at five', 'ms']])
    for (let i = 0; i < PRESET_MAX - 1; i++) savePreset(store, `p${i}`, styleOf(source))
    expect(savePreset(store, 'one more', styleOf(source))).toEqual({ ok: false, why: 'full' })
    expect(deletePreset(store, 'p0')).toHaveLength(PRESET_MAX - 1)
    // what is in the store but is not a style is not read
    store.setItem('kubeast.dashboards.stylePresets', JSON.stringify([{ name: 1 }, { name: 'ok', style: { kind: 'stat' } }]))
    expect(readPresets(store).map((p) => p.name)).toEqual(['ok'])
    store.setItem('kubeast.dashboards.styleClipboard', '{bad')
    expect(readStyle(store)).toBeNull()
    expect(readPanelClip(store)).toBeNull()
    writePanelClip(store, source, 'Service health')
    expect(readPanelClip(store)).toMatchObject({ from: 'Service health', panel: { title: 'Errors', queries: source.queries } })
  })
})

describe('a panel copied to another dashboard', () => {
  const panel: Panel = { ...source, repeat: { variable: 'pod' }, show: { conditions: [{ kind: 'variable', variable: 'env', operator: 'equals', value: 'prod' }] }, queries: [{ refId: 'A', expr: 'rate(x{namespace="$ns",pod="${pod}"}[$__rate_interval])' }] }

  it('lists the variables its queries name that the other dashboard lacks, leaving the built-ins out', () => {
    expect(missingVariables(panel, ['ns'])).toEqual(['env', 'pod'])
    expect(missingVariables(panel, ['ns', 'pod', 'env'])).toEqual([])
  })

  it('leaves out a repeat or a show rule on a variable the other dashboard does not have, else keeps them', () => {
    const out = panelForPaste(panel, ['ns'])
    expect(out.dropped).toEqual(['repeat', 'show'])
    expect(out.panel.repeat).toBeUndefined()
    expect(out.panel.show).toBeUndefined()
    expect(out.missing).toEqual(['pod'])
    const whole = panelForPaste(panel, ['ns', 'pod', 'env'])
    expect([whole.dropped, whole.panel.repeat?.variable, whole.panel.show?.conditions.length]).toEqual([[], 'pod', 1])
    expect(panel.repeat).toBeDefined()
  })
})
