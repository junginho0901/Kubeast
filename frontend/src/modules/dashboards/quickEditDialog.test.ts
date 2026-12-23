import { afterEach, describe, expect, it, vi } from 'vitest'

// The quick edit window drawn in react-dom with a few DOM parts (renderTest.ts): what typed values do to the preview, the
// save button and the save, a conflict and a cancel, as the window wires them.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/ModalFrame', () => ({ ModalFrame: (props: { children?: unknown; footer?: unknown; footerStart?: unknown }) => [props.children, props.footerStart, props.footer] }))
vi.mock('./edit/unit/UnitPicker', () => ({ default: () => null }))

import { createElement } from 'react'

import { mount, type Mounted } from './renderTest'
import QuickEditDialog from './QuickEditDialog'
import type { Panel } from './model'
import type { QuickSave } from './quickEdit'

const panel: Panel = { kind: 'timeseries', title: 'cpu', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], fieldDefaults: { min: 0, max: 100, thresholds: { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 80, color: 'state-crit' }] } } }

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

const open = async (onSave: (p: Panel) => Promise<QuickSave> = vi.fn().mockResolvedValue({ kind: 'saved' })) => {
  const onPreview = vi.fn()
  const onClose = vi.fn()
  const onReadAgain = vi.fn()
  const m = (mounted = await mount(createElement(QuickEditDialog, { panel, title: 'cpu', onPreview, onSave, onReadAgain, onClose })))
  return { m, onPreview, onSave, onClose, onReadAgain }
}
const lastPreview = (f: ReturnType<typeof vi.fn>) => f.mock.calls[f.mock.calls.length - 1][0] as Panel | null

describe('the quick edit window', () => {
  it('shows a valid change on the panel only, and saves that panel', async () => {
    const { m, onPreview, onSave, onClose } = await open()
    expect(m.props(m.find('quick-edit-save')).disabled).toBe(true)
    await m.change(m.find('quick-edit-max'), '50')
    expect(lastPreview(onPreview)?.fieldDefaults?.max).toBe(50)
    expect(lastPreview(onPreview)?.queries).toEqual(panel.queries)
    await m.click(m.find('quick-edit-save'))
    expect(((onSave as ReturnType<typeof vi.fn>).mock.calls[0][0] as Panel).fieldDefaults?.max).toBe(50)
    expect(onClose).toHaveBeenCalled()
  })

  it('draws no preview and cannot save while a number is wrong', async () => {
    const { m, onPreview } = await open()
    await m.change(m.find('quick-edit-min'), 'abc')
    expect(lastPreview(onPreview)).toBeNull()
    expect(m.props(m.find('quick-edit-save')).disabled).toBe(true)
    await m.change(m.find('quick-edit-min'), '0')
    await m.change(m.find('quick-edit-step-1'), '90')
    expect(m.props(m.find('quick-edit-save')).disabled).toBe(false)
  })

  it('has the editor\'s legend and tooltip controls, whose change is saved with the panel', async () => {
    const { m, onPreview } = await open()
    expect(m.find('opt-legend.show')).not.toBeNull()
    expect(m.find('opt-tooltip.mode')).not.toBeNull()
    await m.click(m.find('opt-legend.show'))
    expect(JSON.stringify(lastPreview(onPreview)?.options)).toContain('"showLegend":false')
  })

  it('puts the panel back as it was when the window is closed: the preview is taken off', async () => {
    const { m, onPreview } = await open()
    await m.change(m.find('quick-edit-max'), '50')
    expect(lastPreview(onPreview)).not.toBeNull()
    await m.unmount()
    mounted = null
    expect(lastPreview(onPreview)).toBeNull()
  })

  it('says there are no saved style presets instead of hiding the preset field', async () => {
    const { m } = await open()
    expect(m.find('quick-edit-presets-empty')?.textContent).toBe('dashboards.quick.edit.noPresets')
    expect(m.find('quick-edit-preset')).toBeNull()
  })

  it('names the fields the other person changed too, and starts from the patch that was carried over', async () => {
    const onPreview = vi.fn()
    mounted = await mount(createElement(QuickEditDialog, { panel, title: 'cpu', initial: { max: '70' }, clashed: ['options.tooltip.mode'], onPreview, onSave: vi.fn(), onReadAgain: vi.fn(), onClose: vi.fn() }))
    expect(mounted.find('quick-edit-clashed')?.textContent).toContain('dashboards.quick.edit.clashed')
    expect(lastPreview(onPreview)?.fieldDefaults?.max).toBe(70)
  })

  it('stays open and says why when the save is refused', async () => {
    const { m, onClose } = await open(vi.fn().mockResolvedValue({ kind: 'refused', reason: 'no' }))
    await m.change(m.find('quick-edit-max'), '60')
    await m.click(m.find('quick-edit-save'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('on a conflict offers to read again with the changes kept or dropped, and saves nothing more meanwhile', async () => {
    const onSave = vi.fn().mockResolvedValue({ kind: 'conflict', reason: 'at version 5' })
    const { m, onClose, onReadAgain } = await open(onSave)
    await m.change(m.find('quick-edit-max'), '60')
    await m.click(m.find('quick-edit-save'))
    expect(onClose).not.toHaveBeenCalled()
    expect(m.find('quick-edit-conflict')).not.toBeNull()
    expect(m.props(m.find('quick-edit-save')).disabled).toBe(true)
    await m.click(m.find('quick-edit-read-keep'))
    expect(onReadAgain).toHaveBeenLastCalledWith({ max: '60' })
    await m.click(m.find('quick-edit-read-drop'))
    expect(onReadAgain).toHaveBeenLastCalledWith(null)
    expect(onSave).toHaveBeenCalledTimes(1)
  })
})
