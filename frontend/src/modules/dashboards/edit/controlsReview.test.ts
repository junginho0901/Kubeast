import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { Toggle } from './controls'
import FilePicker from './FilePicker'
import { exploreSizeOf } from '../explore/exploreSize'

// Review fixes of the switches and the file box (G-1, G-6, G-8).

describe('Toggle hint (G-6)', () => {
  it('is tied to the switch as its description', () => {
    const html = renderToStaticMarkup(createElement(Toggle, { on: true, onChange: () => undefined, hint: 'three hidden', testId: 't', children: 'Quiet' }))
    const id = /aria-describedby="([^"]+)"/.exec(html)?.[1]
    expect(id).toBeTruthy()
    expect(html).toContain(`id="${id}"`)
    expect(html).toContain('three hidden')
  })

  it('has no description attribute without a hint', () => {
    expect(renderToStaticMarkup(createElement(Toggle, { on: false, onChange: () => undefined, children: 'Quiet' }))).not.toContain('aria-describedby')
  })
})

describe('FilePicker words (G-8)', () => {
  it('says "them" for a box that takes several files and "it" for one that takes one', () => {
    expect(renderToStaticMarkup(createElement(FilePicker, { accept: '.json', onFiles: () => undefined }))).toContain('dashboards.import.dropFiles')
    expect(renderToStaticMarkup(createElement(FilePicker, { accept: '.json', onFile: () => undefined }))).toContain('dashboards.import.dropFile<')
  })
})

describe('Explore size line (G-1, N-3)', () => {
  const nextRange = { fromMs: 0, toMs: 3_600_000 }
  const base = { store: 'prometheus', draft: 'up', nextRange, resultWidth: 640, ran: null, requests: [], result: null }

  it('asks the points the run will ask: the result width, not a fixed 1000', () => {
    expect(exploreSizeOf(base)).toMatchObject({ points: 640 })
    expect(exploreSizeOf({ ...base, resultWidth: 0 })).toMatchObject({ points: 1000 })
  })

  it('says nothing for another store or an empty box', () => {
    expect(exploreSizeOf({ ...base, store: 'loki' })).toBeNull()
    expect(exploreSizeOf({ ...base, draft: '  ' })).toBeNull()
  })

  it('uses the store\'s sample count of the run on screen, and the estimate when the read asked only for the tail', () => {
    const ran = { fromMs: 0, toMs: 3_600_000 }
    const requests = [{ kind: 'prometheus', refId: 'A', step: 60, instant: false }]
    const whole = { frames: [{}, {}, {}], costs: [{ refId: 'A', samples: 90, askedPoints: 61, wholePoints: 61 }] }
    expect(exploreSizeOf({ ...base, ran, requests, result: whole })).toMatchObject({ fromStore: true, samples: 90, series: 3, points: 61 })
    const tail = { frames: [{}, {}, {}], costs: [{ refId: 'A', samples: 5, askedPoints: 2, wholePoints: 61 }] }
    const est = exploreSizeOf({ ...base, ran, requests, result: tail })
    expect(est?.fromStore).toBeUndefined()
    expect(est?.samples).toBe(183)
  })
})
