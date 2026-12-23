import { describe, expect, it } from 'vitest'

import { applyLinkName, linkNameSuggestions, nameWordAt, namesTableCells } from './linkNames'
import { linkAddressOk } from '../draft'

describe('the names offered in a link address', () => {
  it('finds the word the caret is in', () => {
    expect(nameWordAt('https://x/?a=$', 14)).toEqual({ start: 13, prefix: '', braced: false })
    expect(nameWordAt('https://x/?a=${__val', 20)).toEqual({ start: 13, prefix: '__val', braced: true })
    expect(nameWordAt('https://x/?a=${env}', 19)).toBeNull()
    expect(nameWordAt('plain', 5)).toBeNull()
  })

  it('lists the dashboard variables first and then the built-in names that start with the typed letters', () => {
    expect(linkNameSuggestions('', ['env', 'ns']).slice(0, 3)).toEqual(['env', 'ns', '__value.text'])
    expect(linkNameSuggestions('__value.t', ['env'])).toEqual(['__value.text', '__value.time'])
    expect(linkNameSuggestions('__a', [])).toEqual(['__all_variables'])
    expect(linkNameSuggestions('EN', ['env'])).toEqual(['env'])
    expect(linkNameSuggestions('zzz', ['env'])).toEqual([])
  })

  it('offers the other cells of a row in a table only, and says when an address names them elsewhere', () => {
    expect(linkNameSuggestions('__data', [])).toEqual([])
    expect(linkNameSuggestions('__data', [], true)).toEqual(['__data.fields[0]', '__data.fields["name"]'])
    expect(namesTableCells('https://x/?a=${__data.fields[0]}')).toBe(true)
    expect(namesTableCells('https://x/?a=${__value.raw}')).toBe(false)
  })

  it('writes the pick over the typed word and puts the caret after it', () => {
    expect(applyLinkName('https://x/?a=$e&b=1', 15, 'env')).toEqual({ text: 'https://x/?a=${env}&b=1', caret: 19 })
    expect(applyLinkName('https://x/?a=${__va}', 19, '__value.raw')).toEqual({ text: 'https://x/?a=${__value.raw}', caret: 27 })
    expect(applyLinkName('x=$', 3, '__field.labels.')).toEqual({ text: 'x=${__field.labels.}', caret: 19 })
    expect(applyLinkName('nothing', 7, 'env')).toBeNull()
  })

  it('names that the editor takes as an address', () => {
    expect(linkAddressOk('https://example.com/?t=${__value.time}&c=${__data.fields[0]}&d=${__data.fields["pod"]}&n=${__field.displayName}')).toBe(true)
    expect(linkAddressOk('/dashboards/0123abcd-0123-4abc-8abc-0123456789ab?${__url_time_range}&${__all_variables}')).toBe(true)
  })
})
