// What the editors do to a dashboard document, as functions of the document: the editor tab and the view's edit mode
// make the same changes (a panel applied, copied or taken out) and a new panel is put in the first free place at its
// kind's size.

import type { Dashboard, Panel } from '../model'
import { copyOf, newPanelKey, type PlaceForm } from './draft'
import { addToSection, editSections, findPanel, placePanel, removeFromSections, startSize, writeLayout } from './layoutEdit'

/** The panel form's place of a panel the layout holds: its section and cells. */
export function placeFormOf(doc: Dashboard, key: string): PlaceForm {
  const at = findPanel(editSections(doc.spec.layout), key)
  const i = at?.item
  return { section: at?.section ?? 0, x: String(i?.x ?? 0), y: String(i?.y ?? 0), w: String(i?.w ?? 12), h: String(i?.h ?? 8) }
}

/** The place form a new panel starts with: the first section, its size and cell the kind's and the first free place's. */
export function newPlaceForm(doc: Dashboard, kind = 'timeseries'): PlaceForm {
  const items = editSections(doc.spec.layout)[0]?.items ?? []
  const size = startSize(kind)
  const at = addToSection([{ items }], 0, '', size)[0].items.find((i) => i.panel === '')
  return { section: 0, x: String(at?.x ?? 0), y: String(at?.y ?? 0), w: String(size.w), h: String(size.h) }
}

/** The name the saved document holds this library panel's link under, when the draft has it no more: a person who may not read the library panel can save the link only there. */
function savedNameOf(doc: Dashboard, panel: Panel, saved?: Dashboard): string | undefined {
  const id = panel.libraryPanel?.id
  if (!id) return undefined
  return Object.entries(saved?.spec.panels ?? {}).find(([name, p]) => p.kind === panel.kind && p.libraryPanel?.id === id && !(name in (doc.spec.panels ?? {})))?.[0]
}

/** The document with a panel applied: one that is there moved by the numbers, a new one (no key) put in the first free place at its kind's size. A new one takes no name the saved document has: a save reads a panel under that name as the saved one. */
export function applyPanelTo(doc: Dashboard, key: string | null, panel: Panel, place: PlaceForm, saved?: Dashboard): Dashboard {
  const out = copyOf(doc)
  const name = key ?? savedNameOf(out, panel, saved) ?? newPanelKey(out.spec.panels ?? {}, saved?.spec.panels)
  out.spec.panels = { ...(out.spec.panels ?? {}), [name]: panel }
  if (key) {
    out.spec.layout = placePanel(out.spec.layout, name, { section: place.section, x: Number(place.x), y: Number(place.y), w: Number(place.w), h: Number(place.h) })
  } else {
    const sections = editSections(out.spec.layout)
    const to = Math.min(Math.max(place.section, 0), sections.length - 1)
    out.spec.layout = writeLayout(addToSection(sections, to, name, startSize(panel.kind)), out.spec.layout)
  }
  return out
}

/** The document with a copy of a panel, in the first free place of its section at its size. */
export function duplicatePanelIn(doc: Dashboard, key: string, saved?: Dashboard): Dashboard {
  const out = copyOf(doc)
  const copy = newPanelKey(out.spec.panels, saved?.spec.panels)
  const sections = editSections(out.spec.layout)
  const at = findPanel(sections, key)
  out.spec.panels[copy] = copyOf(out.spec.panels[key])
  out.spec.layout = writeLayout(addToSection(sections, at?.section ?? 0, copy, { w: at?.item.w ?? 12, h: at?.item.h ?? 8 }), out.spec.layout)
  return out
}

/** The document without a panel; its section falls up. */
export function deletePanelFrom(doc: Dashboard, key: string): Dashboard {
  const out = copyOf(doc)
  delete out.spec.panels[key]
  out.spec.layout = writeLayout(removeFromSections(editSections(out.spec.layout), key), out.spec.layout)
  return out
}
