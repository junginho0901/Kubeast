import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { writesFormat } from './momentFormat'
import { formattedText, formatValue, isShownUnit, KINDS, UNIT_ROWS } from './valueFormat'

// The text of each unit for the same values: [prefix, text, suffix] as a panel is given them.
const file = JSON.parse(readFileSync(join(__dirname, 'unitText.cases.json'), 'utf8')) as {
  values: (number | null)[]
  asWritten: Record<string, [string, string, string][]>
  // what a Grafana 13.2.4 screen showed, and where ours is meant to differ from it
  shown: { unit: string; zone?: string; nowMs?: number; values: number[]; texts: string[] }[]
  // every unit but the dates, as a Grafana 13.2.4 screen wrote the first seven values
  grafana: Record<string, string[]>
  keptDifferent: { unit: string; zone?: string; value: number; grafana: string; ours: string }[]
  formats: { written: string[]; notWritten: string[] }
}

describe('the text of a unit', () => {
  it.each(Object.keys(file.asWritten))('%s is written as kept', (unit) => {
    const got = file.values.map((v) => {
      const f = formatValue(v, unit)
      return [f.prefix ?? '', f.text, f.suffix ?? '']
    })
    expect(got).toEqual(file.asWritten[unit])
  })
})

describe('the text of a unit beside Grafana’s', () => {
  it.each(Object.keys(file.grafana))('%s reads as Grafana’s but where it is kept different', (unit) => {
    const values = file.values.slice(0, 7) as number[]
    const want = values.map((v, i) => file.keptDifferent.find((c) => c.unit === unit && c.value === v && !c.zone)?.ours ?? file.grafana[unit][i])
    expect(values.map((v) => formattedText(formatValue(v, unit)))).toEqual(want)
  })
})

describe('a unit written by hand or with its decimals', () => {
  const written = (v: number, unit: string, decimals?: number) => formattedText(formatValue(v, unit, decimals))

  it('reads a step before a unit symbol in si:, and writes another unit whole', () => {
    expect(written(1234, 'si:kPa')).toBe('1.23 MPa')
    expect(written(101325, 'si:Pa')).toBe('101 kPa')
    expect(written(1234, 'si:mol')).toBe('1.23 kmol')
    expect(written(1234, 'si:pH')).toBe('1.23 kpH')
    expect(written(1234, 'si:messages')).toBe('1.23 kmessages')
    expect(written(1234, 'si:kVA')).toBe('1.23 MVA')
    expect(written(1234, 'si:PS')).toBe('1.23 kPS')
    expect(written(1234, 'si:PF')).toBe('1.23 kPF')
    // one letter is the unit, not a step
    expect(written(0.00123, 'si:m')).toBe('0.00123 m')
  })

  it('reads a step before every symbol the table scales by SI, but R', () => {
    const symbols = [...new Set(UNIT_ROWS.filter((r) => r.kind === 'si' && r.suffix).map((r) => r.suffix!))]
    // PR and ER are words more often than a roentgen with a step
    expect(symbols.filter((s) => written(1234, `si:k${s}`) !== `1.23 M${s}`)).toEqual(['R'])
  })

  it('takes the decimals given', () => {
    expect(written(100.456, 'string', 1)).toBe('100.5')
    expect(written(255.5, 'hex', 1)).toBe('FF.8')
    expect(written(1234, 'sci', 2)).toBe('1.23e+3')
    expect(written(1234.5, 'currency:financial:€', 2)).toBe('€1,234.50')
    expect(written(1234, 'currencyUSD', 1)).toBe('$1.2K')
  })
})

describe('the unit table', () => {
  it('has a way of working out every row, and each row once', () => {
    expect(UNIT_ROWS.filter((r) => !KINDS[r.kind]).map((r) => r.id)).toEqual([])
    expect(new Set(UNIT_ROWS.map((r) => r.id)).size).toBe(UNIT_ROWS.length)
  })

  it('has the text of every row kept', () => {
    const kept = new Set([...Object.keys(file.asWritten), ...Object.keys(file.grafana), ...file.shown.map((c) => c.unit), ...file.keptDifferent.map((c) => c.unit)])
    expect(UNIT_ROWS.map((r) => r.id).filter((id) => !kept.has(id))).toEqual([])
  })

  it.each(['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty'])('writes %s after the number, as any unknown unit', (unit) => {
    expect(formatValue(2, unit)).toEqual({ text: '2', suffix: ` ${unit}` })
  })
})

describe('dates, durations and clocks', () => {
  const written = (v: number, unit: string, at?: { zone?: string; nowMs?: number }) => formattedText(formatValue(v, unit, undefined, at))

  it.each(file.shown)('$unit reads as Grafana showed it ($zone)', ({ unit, zone, nowMs, values, texts }) => {
    expect(values.map((v) => written(v, unit, { zone, nowMs }))).toEqual(texts)
  })

  it.each(file.keptDifferent)('$unit of $value is ours, not Grafana’s', ({ unit, zone, value, grafana, ours }) => {
    expect(written(value, unit, { zone })).toBe(ours)
    expect(ours).not.toBe(grafana)
  })

  it('takes no decimals', () => {
    for (const unit of ['dateTimeAsIso', 'dtdurations', 'dthms', 'clocks']) expect(formatValue(61, unit, 3), unit).toEqual(formatValue(61, unit))
  })

  it('writes the zone’s clock across a change to summer time', () => {
    // New York skips from 02:00 to 03:00 on 2026-03-08 and shows 01:00 to 02:00 twice on 2026-11-01
    const at = { zone: 'America/New_York' }
    expect(written(Date.UTC(2026, 2, 8, 6, 59, 59), 'dateTimeAsIso', at)).toBe('2026-03-08 01:59:59')
    expect(written(Date.UTC(2026, 2, 8, 7, 0, 0), 'dateTimeAsIso', at)).toBe('2026-03-08 03:00:00')
    expect(written(Date.UTC(2026, 10, 1, 5, 30), 'time:HH:mm Z', at)).toBe('01:30 -04:00')
    expect(written(Date.UTC(2026, 10, 1, 6, 30), 'time:HH:mm Z', at)).toBe('01:30 -05:00')
  })

  it('writes a format it cannot read as ISO, and a zone it does not know as the viewer’s', () => {
    expect(written(0, 'time:Do MMM', { zone: 'utc' })).toBe('1970-01-01 00:00:00')
    expect(written(0, 'dateTimeAsIso', { zone: 'Nowhere/City' })).toBe(written(0, 'dateTimeAsIso'))
  })

  it('keeps a year under 100 as it is', () => {
    // the empty time of a Go program
    expect(written(-62_135_596_800_000, 'dateTimeAsIso', { zone: 'utc' })).toBe('0001-01-01 00:00:00')
  })

  it('leaves a number no date is made of', () => {
    expect(written(1e18, 'dateTimeAsIso')).toBe('1000000000000000000')
    expect(written(Infinity, 'dateTimeFromNow')).toBe('∞')
  })

  it('changes words at Moment.js’s bounds', () => {
    const ago = (s: number) => written(0, 'dateTimeFromNow', { nowMs: s * 1000 })
    const m = 60
    const h = 3600
    const d = 86400
    expect([0, 44, 45, 89, 90, 44 * m, 45 * m, 89 * m, 90 * m, 21 * h, 22 * h, 35 * h, 36 * h, 25 * d, 26 * d, 45 * d, 46 * d, 319 * d, 320 * d, 547 * d, 548 * d].map(ago)).toEqual([
      'a few seconds ago', 'a few seconds ago', 'a minute ago', 'a minute ago', '2 minutes ago', '44 minutes ago', 'an hour ago', 'an hour ago', '2 hours ago', '21 hours ago', 'a day ago', 'a day ago', '2 days ago', '25 days ago', 'a month ago', 'a month ago', '2 months ago', '10 months ago', 'a year ago', 'a year ago', '2 years ago'])
  })

  it('knows the formats the import is told', () => {
    for (const f of file.formats.written) expect(writesFormat(f), f).toBe(true)
    for (const f of file.formats.notWritten) expect(f === '' || !writesFormat(f), f).toBe(true)
  })

  it('keeps the shown text in a CSV for the new units alone', () => {
    expect(UNIT_ROWS.filter((r) => isShownUnit(r.id)).map((r) => r.id).sort()).toEqual(['clockms', 'clocks', 'dateTimeAsIso', 'dateTimeAsLocal', 'dateTimeAsSystem', 'dateTimeAsUS', 'dateTimeFromNow', 'dtdhms', 'dtdurationms', 'dtdurations', 'dthms', 'timeticks'])
  })
})
