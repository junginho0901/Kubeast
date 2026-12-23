import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { ChangeTable, SaveAiChanges } from './AssistParts'
import { useAiChanged } from './useAiChanged'

// What the AI help changed stays past the panel editor's Apply and is what the Save dialog lists (E-1: the difference
// before a save): the AI's fields with their first "before", never a field the person changed, nothing for a deleted panel.

const unit = { key: 'unit', before: '', after: 'bytes' }
const size = { key: 'size', before: '6×4', after: '12×8' }
const hook = () => fakeRender(() => useAiChanged())

beforeEach(() => fakeUnmount())

describe('what the Save dialog is told', () => {
  it('holds the AI changes of an Apply under the panel, and lists them in the dialog with before and after', () => {
    hook().carry('p1', 'CPU', { changes: [unit, size], touched: [] })
    const { byPanel } = hook()
    expect(byPanel.p1).toEqual({ title: 'CPU', changes: [unit, size] })
    const tables = elementsOf(SaveAiChanges({ byPanel }), (_p, type) => type === ChangeTable)
    expect(tables).toHaveLength(1)
    expect(tables[0].props.changes).toEqual([unit, size])
  })

  it('shows nothing in the dialog when the AI set nothing', () => {
    hook().carry('p1', 'CPU', { changes: [], touched: [] })
    hook().carry('p2', 'Mem', undefined)
    expect(hook().byPanel).toEqual({})
    expect(SaveAiChanges({ byPanel: {} })).toBeNull()
  })

  it('keeps a change through a later editing of the panel, with its first "before", and lets go of a field the person then changed', () => {
    hook().carry('p1', 'CPU', { changes: [unit, size], touched: [] })
    hook().carry('p1', 'CPU', { changes: [{ key: 'unit', before: 'bytes', after: 'MiB' }], touched: ['size'] })
    expect(hook().byPanel.p1.changes).toEqual([{ key: 'unit', before: '', after: 'MiB' }])
    hook().carry('p1', 'CPU', { changes: [], touched: ['unit'] })
    expect(hook().byPanel).toEqual({})
  })

  it('is for each panel, a new panel has a slot of its own, and a deleted panel takes its changes with it', () => {
    hook().carry(null, 'New', { changes: [unit], touched: [] })
    hook().carry(null, 'Another', { changes: [size], touched: [] })
    hook().carry('p1', 'CPU', { changes: [unit], touched: [] })
    expect(Object.keys(hook().byPanel).sort()).toEqual(['new-0', 'new-1', 'p1'])
    hook().drop('p1')
    expect(Object.keys(hook().byPanel).sort()).toEqual(['new-0', 'new-1'])
  })

  it('leaves out the preview time range: it is not saved with the panel', () => {
    hook().carry('p1', 'CPU', { changes: [unit, { key: 'time', before: 'a', after: 'b' }], touched: [] })
    expect(hook().byPanel.p1.changes.map((c) => c.key)).toEqual(['unit'])
  })
})
