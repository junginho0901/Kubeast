import { act, createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The builder's lists are of the store it reads: another store in its place is asked anew, not shown the last one's.

vi.mock('react-i18next', async (actual) => ({ ...(await actual<Record<string, unknown>>()), useTranslation: () => ({ t: (k: string) => k }) }))
const pickers = vi.hoisted(() => new Map<string, { items: { value: string }[]; onOpen?: () => void }>())
vi.mock('../SearchPicker', () => ({ default: (p: { testId?: string; ariaLabel?: string; items: { value: string }[]; onOpen?: () => void }) => { pickers.set(p.testId ?? p.ariaLabel ?? '', p); return null } }))

import { mount, type Mounted } from '@/testing/renderTest'
import PromQueryBuilder from './PromQueryBuilder'
import type { BuilderSource } from './source'

const store = (name: string): BuilderSource => ({
  at: `c ${name}`,
  metrics: async () => ({ items: [{ name: `up_of_${name}` }], truncated: false }),
  labelNames: async () => ({ items: [`label_of_${name}`], truncated: false }),
  labelValues: async () => ({ items: [`value_of_${name}`], truncated: false }),
  reads: () => 0,
})
const draw = (source: BuilderSource) => createElement(PromQueryBuilder, { value: 'up{job="a"}', onChange: () => {}, onRun: () => {}, source, completion: { suggest: async () => ({ items: [] }) } } as never)

let m: Mounted | null = null
afterEach(async () => { await m?.unmount(); m = null; pickers.clear() })

describe('the builder lists of another store', () => {
  it('asks the metric names, label names and label values anew', async () => {
    m = await mount(draw(store('one')))
    const listed = (end: string) => [...pickers].find(([id]) => id.endsWith(end))![1].items.map((i) => i.value)
    const open = async () => {
      await act(async () => { for (const [id, p] of pickers) if (/-(metric|label-name|label-value)$/.test(id)) p.onOpen?.() })
      await m!.settle()
    }
    await open()
    expect([listed('-metric'), listed('-label-name'), listed('-label-value')]).toEqual([['up_of_one'], ['label_of_one'], ['value_of_one']])
    await m.render(draw(store('two')))
    await m.settle()
    expect([listed('-metric'), listed('-label-name'), listed('-label-value')]).toEqual([['up_of_two'], ['label_of_two'], ['value_of_two']])
  })

  it('asks anew for the label names beside an operation and for the metric picked', async () => {
    const read: string[] = []
    const counted = (name: string): BuilderSource => ({ ...store(name), metrics: async (of) => { read.push(`${name} metric ${of}`); return { items: [], truncated: false } } })
    const grouped = (source: BuilderSource) => createElement(PromQueryBuilder, { value: 'sum by (job) (up)', onChange: () => {}, onRun: () => {}, source, completion: { suggest: async () => ({ items: [] }) } } as never)
    m = await mount(grouped(counted('one')))
    const group = () => [...pickers].filter(([id]) => /-op$|group/.test(id) || !/-(metric|label-name|label-value)$/.test(id))
    const open = async () => {
      await act(async () => { for (const [, p] of group()) p.onOpen?.() })
      await m!.settle()
    }
    await open()
    expect(group().flatMap(([, p]) => p.items.map((i) => i.value))).toContain('label_of_one')
    await m.render(grouped(counted('two')))
    await m.settle()
    expect(group().flatMap(([, p]) => p.items.map((i) => i.value))).toContain('label_of_two')
    expect(read).toContain('two metric up')
  })
})
