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

  it('goes to the next panel added when it was never saved', () => {
    let doc = blankDashboard()
    for (const kind of ['timeseries', 'timeseries']) doc = applyPanelTo(doc, null, blankPanel(kind), newPlaceForm(doc, kind))
    doc = deletePanelFrom(doc, 'panel-2')
    doc = applyPanelTo(doc, null, blankPanel('alertlist'), newPlaceForm(doc, 'alertlist'))
    expect(doc.spec.panels['panel-2']).toEqual({ kind: 'alertlist', title: '' })
  })
})
