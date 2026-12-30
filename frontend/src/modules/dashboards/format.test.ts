import { describe, expect, it } from 'vitest'

import { consistentToken, displayValue, formattedText, mapValue, reduce, seriesName, seriesToken, thresholdToken, toFixed, tokenColor, tokenOfGrafanaColor } from './format'
import { formatValue } from '@/utils/valueFormat'

// How a panel writes a value and picks its colour: Grafana's unit IDs (bytes, percentunit and reqps the most), its
// decimals, thresholds, mappings and reducers, and the theme tokens.

const text = (v: number | null, unit?: string, decimals?: number) => formattedText(formatValue(v, unit, decimals))

describe('values', () => {
  it('writes the units the panels name most', () => {
    expect([
      text(1536, 'bytes'), text(1_500_000, 'decbytes'), text(0.873, 'percentunit'), text(87.3, 'percent'),
      text(1520, 'reqps'), text(0.25, 's'), text(90, 's'), text(250, 'ms'), text(42, ''), text(42, 'no-such-unit'), text(12, 'suffix: pods'),
    ]).toEqual(['1.50 KiB', '1.50 MB', '87.3%', '87.3%', '1.52K req/s', '250 ms', '1.50 min', '250 ms', '42', '42 no-such-unit', '12 pods'])
  })

  it('takes the decimals a field gives, and works them out as Grafana does otherwise', () => {
    expect([toFixed(1.23456, 2), toFixed(1.5), toFixed(0.0123), toFixed(100), toFixed(2, 2)]).toEqual(['1.23', '1.50', '0.0123', '100', '2.00'])
    expect(text(null, 'bytes')).toBe('-')
  })

  it('reduces a series as the calcs of reduceOptions do', () => {
    const v = [3, null, 1, 4, null]
    expect(['lastNotNull', 'last', 'firstNotNull', 'mean', 'max', 'min', 'sum', 'count', 'range', 'diff'].map((c) => reduce(v, c)))
      .toEqual([4, null, 3, 8 / 3, 4, 1, 8, 3, 3, 1])
    // for counters: a fall is a restart and the new value counts (not what Grafana does); count leaves empty values out
    expect(reduce([1, 5, 2, 4], 'delta')).toBe(8)
    expect(reduce([100, 200, 5, 105], 'delta')).toBe(205)
    expect(displayValue(1500, { unit: 'string' }).text).toBe('1500')
    expect(reduce([1, null, 3], 'count')).toBe(2)
  })

  it('works out the calcs Grafana names, and gives nothing for one it does not know', () => {
    const v = [1, 2, 3, 4, 100, 5]
    expect(reduce(v, 'median')).toBe(3.5)
    expect(reduce(v, 'p95')).toBe(100)
    expect(reduce([100, 150], 'diffperc')).toBe(50)
    expect([reduce(v, 'nope'), reduce(v, 'allIsZero')]).toEqual([null, null])
  })

  it('maps a value to the text and colour of a value mapping, and an empty one to the field\'s no-value text', () => {
    const mappings = [
      { type: 'value', options: { '1': { text: 'Up', color: 'green' } } },
      { type: 'range', options: { from: 2, to: 10, result: { text: 'Some', color: 'orange' } } },
      { type: 'special', options: { match: 'null', result: { text: 'Gone' } } },
    ]
    expect([mapValue(1, mappings), mapValue(5, mappings), mapValue(null, mappings), mapValue(20, mappings)]).toEqual([
      { text: 'Up', token: 'state-ok' }, { text: 'Some', token: 'state-warn' }, { text: 'Gone', token: undefined }, undefined,
    ])
    expect(displayValue(null, { noValue: 'n/a' })).toEqual({ text: 'n/a', token: undefined })
    expect(displayValue(0.5, { unit: 'percentunit' }).text).toBe('50%')
  })

  it('reads a /…/flags regex mapping and fills its groups into the text', () => {
    const map = (pattern: string, text: string) => [{ type: 'regex', options: { pattern, result: { text } } }]
    expect(mapValue('FOO', map('/^foo$/i', 'yes'))?.text).toBe('yes')
    expect(mapValue('foo-12', map('(\\w+)-(\\d+)', '$1 n$2'))?.text).toBe('foo n12')
    // a plain pattern matches the whole value only; part of one takes /…/
    expect(mapValue('xfoobar', map('foo', 'x'))).toBeUndefined()
    expect(mapValue('foo', map('foo', 'x'))?.text).toBe('x')
    expect(mapValue('/healthz', map('/healthz', 'x'))).toBeUndefined()
    expect(mapValue('xfoobar', map('/foo/', 'x'))?.text).toBe('xxbar')
    expect(mapValue('foobar', map('/o+/', '0'))?.text).toBe('f0bar')
    expect(mapValue('a12b', map('/(\\d+)/', '<$1>'))?.text).toBe('a<12>b')
  })

  it('converts bytes written in larger units and booleans, and keeps an unconverted unit beside its number', () => {
    // 2 GiB; 1.5 kB of 1000 bytes; yes/no of 0 and 1
    expect(formattedText(formatValue(2, 'gbytes'))).toBe('2 GiB')
    expect(formattedText(formatValue(1.5, 'deckbytes'))).toBe('1.50 kB')
    expect([formatValue(0, 'bool_yes_no').text, formatValue(1, 'bool_on_off').text]).toEqual(['No', 'On'])
    expect(formattedText(formatValue(3, 'furlongs'))).toBe('3 furlongs')
  })
})

describe('colours', () => {
  it('picks the threshold step a value is in, by value or by its share of min to max', () => {
    const steps = { mode: 'absolute', steps: [{ color: 'state-ok', value: null }, { color: 'state-warn', value: 70 }, { color: 'state-crit', value: 90 }] }
    expect([thresholdToken(10, steps), thresholdToken(70, steps), thresholdToken(95, steps), thresholdToken(null, steps)]).toEqual(['state-ok', 'state-warn', 'state-crit', undefined])
    expect(thresholdToken(0.8, { ...steps, mode: 'percentage' }, 0, 1)).toBe('state-warn')
  })

  it('reads purple as the theme\'s violet (series-2), not the red series-5, as the importer does', () => {
    expect([tokenOfGrafanaColor('purple'), tokenOfGrafanaColor('dark-purple'), tokenOfGrafanaColor('#B877D9')]).toEqual(['series-2', 'series-2', 'series-2'])
  })

  it('names only theme tokens, as the importer reads a Grafana colour', () => {
    expect([tokenOfGrafanaColor('semi-dark-red'), tokenOfGrafanaColor('#73BF69'), tokenOfGrafanaColor('rgb(50, 116, 217)'), tokenOfGrafanaColor('#808080'), tokenOfGrafanaColor('nonsense')])
      .toEqual(['state-crit', 'state-ok', 'state-info', 'neutral', 'neutral'])
    expect([tokenColor('series-3'), tokenColor('state-warn'), tokenColor('#ff0000'), seriesToken(10), seriesToken(11)])
      .toEqual(['var(--color-series-3)', 'var(--color-state-warn)', 'var(--color-neutral)', 'series-1', 'series-2'])
  })
})

describe('series names', () => {
  it('writes the legend format, and the metric with its labels without one', () => {
    const labels = { __name__: 'up', job: 'api', pod: 'api-0' }
    expect([seriesName(labels, '{{ pod }} ({{job}})'), seriesName(labels), seriesName(labels, '__auto'), seriesName({}), seriesName(labels, '{{missing}}x')])
      .toEqual(['api-0 (api)', 'up{job="api", pod="api-0"}', 'up{job="api", pod="api-0"}', '{}', 'x'])
  })
})

describe('consistentToken', () => {
  it('gives one name one token wherever it is and always one of the series tokens', () => {
    expect(consistentToken('api-0')).toBe(consistentToken('api-0'))
    expect(consistentToken('api-0')).toMatch(/^series-\d+$/)
    const used = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(consistentToken))
    expect(used.size).toBeGreaterThan(2)
  })
})

describe('locale, pps and eps units', () => {
  it('locale writes comma digits, en-US, up to three decimals or the panel decimals', () => {
    expect([text(1234567.8912, 'locale'), text(-1234.5, 'locale'), text(0, 'locale'), text(1234.5, 'locale', 0), text(1, 'locale', 2)]).toEqual(['1,234,567.891', '-1,234.5', '0', '1,235', '1.00'])
  })
  it('pps and eps carry their unit', () => {
    expect([text(1500, 'pps'), text(12, 'pps'), text(1500, 'eps'), text(3, 'eps')]).toEqual(['1.50 kp/s', '12 p/s', '1.50K evt/s', '3 evt/s'])
  })
})
