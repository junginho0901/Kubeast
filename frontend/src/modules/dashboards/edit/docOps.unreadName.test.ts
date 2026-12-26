import { describe, expect, it } from 'vitest'

import { applyPanelTo, deletePanelFrom, duplicatePanelIn, newPlaceForm } from './docOps'
import { blankDashboard, blankPanel } from './draft'

// The server refuses a panel of the same kind that holds nothing under a linked panel's name the person may not read
// (library.go emptiedUnread): a new panel must not take the name of one the saved document holds.
describe('the name of a removed panel', () => {
  const saved = () => {
    let doc = blankDashboard()
    for (const kind of ['timeseries', 'alertlist']) doc = applyPanelTo(doc, null, blankPanel(kind), newPlaceForm(doc, kind))
    return doc
  }

  it('is not given to a panel added or copied while the saved document has it', () => {
    const was = saved()
    const removed = deletePanelFrom(was, 'panel-2')
    const added = applyPanelTo(removed, null, blankPanel('alertlist'), newPlaceForm(removed, 'alertlist'), was)
    expect(Object.keys(added.spec.panels)).toEqual(['panel-1', 'panel-3'])
    expect(Object.keys(duplicatePanelIn(removed, 'panel-1', was).spec.panels)).toEqual(['panel-1', 'panel-3'])
  })

  it('is given back to the same library panel pasted again, the only name a person who may not read it can save it under', () => {
    const linked = { ...blankPanel('alertlist'), libraryPanel: { id: 'lib-1' } }
    const was = applyPanelTo(saved(), 'panel-2', linked, { section: 0, x: '0', y: '8', w: '12', h: '8' })
    const removed = deletePanelFrom(was, 'panel-2')
    const paste = (panel: typeof linked) => Object.keys(applyPanelTo(removed, null, panel, newPlaceForm(removed, 'alertlist'), was).spec.panels)
    expect(paste(linked)).toEqual(['panel-1', 'panel-2'])
    expect(paste({ ...linked, libraryPanel: { id: 'lib-2' } })).toEqual(['panel-1', 'panel-3'])
  })

  it('goes to the next panel added when it was never saved', () => {
    let doc = blankDashboard()
    for (const kind of ['timeseries', 'timeseries']) doc = applyPanelTo(doc, null, blankPanel(kind), newPlaceForm(doc, kind))
    doc = deletePanelFrom(doc, 'panel-2')
    doc = applyPanelTo(doc, null, blankPanel('alertlist'), newPlaceForm(doc, 'alertlist'))
    expect(doc.spec.panels['panel-2']).toEqual({ kind: 'alertlist', title: '' })
  })
})
