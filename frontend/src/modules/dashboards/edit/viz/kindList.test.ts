import { describe, expect, it } from 'vitest'

import { DRAWN_KINDS } from '../../model'
import en from '../../locales/en.json'
import ko from '../../locales/ko.json'
import type { ObsSources } from '@/utils/obsSources'
import { COMMON_KINDS, SECTIONED_KINDS, SECTIONS, commonOf, galleryKinds, gallerySections, nextFocus, sectionOf } from './kindList'
import { SKETCHED_KINDS } from './kindDrawings'

const words = (k: string) => `${k} Name of ${k}`

describe('the kind gallery list', () => {
  it('lists every kind the model draws, from the model, without a list of its own', () => {
    expect(galleryKinds(undefined)).toEqual([...DRAWN_KINDS])
    const all = gallerySections(galleryKinds(undefined), '', words).flatMap((s) => s.kinds)
    expect([...all].sort()).toEqual([...DRAWN_KINDS].sort())
  })

  it('puts a kind the sections do not know in "other", so a kind added to the model shows by itself', () => {
    expect(sectionOf('not-a-kind')).toBe('other')
    const out = gallerySections(['text', 'not-a-kind'], '', words)
    expect(out[out.length - 1]).toEqual({ id: 'other', kinds: ['not-a-kind'] })
  })

  it('keeps the kinds with a section, a drawing and a line to ones the model draws', () => {
    for (const k of SECTIONED_KINDS) expect(DRAWN_KINDS as readonly string[], `section of ${k}`).toContain(k)
    for (const k of SKETCHED_KINDS) expect(DRAWN_KINDS as readonly string[], `drawing of ${k}`).toContain(k)
    for (const k of DRAWN_KINDS) {
      expect(SECTIONED_KINDS, `section of ${k}`).toContain(k)
      expect(SKETCHED_KINDS, `drawing of ${k}`).toContain(k)
      for (const cat of [en, ko]) expect((cat.dashboards.edit.gallery.desc as Record<string, string>)[k], `line of ${k}`).toBeTruthy()
    }
    for (const id of SECTIONS) for (const cat of [en, ko]) expect((cat.dashboards.edit.gallery.section as Record<string, string>)[id]).toBeTruthy()
    expect(Object.keys(en.dashboards.edit.gallery.desc)).toEqual(Object.keys(ko.dashboards.edit.gallery.desc))
  })

  it('leaves out a kind that reads a store the cluster lacks, and keeps the kind in use', () => {
    const none = { logs: { state: 'off' }, traces: { state: 'off' }, metrics: { state: 'on' }, alerts: 'off' } as unknown as ObsSources
    const list = galleryKinds(none)
    for (const k of ['logs', 'traces', 'alertlist']) expect(list).not.toContain(k)
    expect(galleryKinds(none, 'logs')).toContain('logs')
    expect(commonOf(list)).toEqual([...COMMON_KINDS])
  })

  it('has six most used kinds, all of them kinds the model draws', () => {
    expect(COMMON_KINDS).toHaveLength(6)
    for (const k of COMMON_KINDS) expect(DRAWN_KINDS as readonly string[]).toContain(k)
  })
})

describe('the search', () => {
  const kinds = [...DRAWN_KINDS]
  it('matches the name, the line and the id, every word of the search', () => {
    const w = (k: string) => (k === 'heatmap' ? 'Heatmap shaded cells' : `${k}`)
    expect(gallerySections(kinds, 'shaded', w).flatMap((s) => s.kinds)).toEqual(['heatmap'])
    expect(gallerySections(kinds, 'HEAT cells', w).flatMap((s) => s.kinds)).toEqual(['heatmap'])
    expect(gallerySections(kinds, 'heat nomatch', w)).toEqual([])
  })
  it('matches the name of the section as the person reads it', () => {
    const w = (k: string) => `${k} ${sectionOf(k) === 'lists' ? 'Lists' : ''}`
    expect(gallerySections(kinds, 'lists', w).flatMap((s) => s.kinds).sort()).toEqual(['alertlist', 'annolist', 'dashlist', 'issues'])
  })
  it('keeps the sections in order and drops the empty ones', () => {
    const out = gallerySections(kinds, '', words)
    expect(out.map((s) => s.id)).toEqual(SECTIONS.filter((id) => kinds.some((k) => sectionOf(k) === id)))
    expect(out.every((s) => s.kinds.length > 0)).toBe(true)
  })
})

describe('the arrow keys', () => {
  it('step by one across a row, by the columns down a column, and stop at the ends', () => {
    expect(nextFocus(2, 'ArrowRight', 6)).toBe(3)
    expect(nextFocus(2, 'ArrowLeft', 6)).toBe(1)
    expect(nextFocus(0, 'ArrowLeft', 6)).toBe(0)
    expect(nextFocus(5, 'ArrowRight', 6)).toBe(5)
    expect(nextFocus(1, 'ArrowDown', 6, 3)).toBe(4)
    expect(nextFocus(4, 'ArrowUp', 6, 3)).toBe(1)
    expect(nextFocus(4, 'ArrowDown', 6, 3)).toBe(5)
  })
  it('go to the first and last card on Home and End, and take no other key', () => {
    expect(nextFocus(3, 'Home', 6)).toBe(0)
    expect(nextFocus(3, 'End', 6)).toBe(5)
    expect(nextFocus(3, 'a', 6)).toBeNull()
    expect(nextFocus(0, 'End', 0)).toBeNull()
  })
})
