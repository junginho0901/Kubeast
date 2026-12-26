import { describe, expect, it } from 'vitest'

import { applyPanelTo, deletePanelFrom, newPlaceForm } from './docOps'
import { blankDashboard, blankPanel } from './draft'

// The server takes a panel of another kind under a linked panel's name for a new panel (library.go emptiedUnread),
// because the editor does give a removed panel's name to the next one added.
describe('the name of a removed panel', () => {
  it('goes to the next panel added, of its own kind', () => {
    let doc = blankDashboard()
    for (const kind of ['timeseries', 'timeseries']) doc = applyPanelTo(doc, null, blankPanel(kind), newPlaceForm(doc, kind))
    doc = deletePanelFrom(doc, 'panel-2')
    doc = applyPanelTo(doc, null, blankPanel('alertlist'), newPlaceForm(doc, 'alertlist'))
    expect(doc.spec.panels['panel-2']).toEqual({ kind: 'alertlist', title: '' })
  })
})
