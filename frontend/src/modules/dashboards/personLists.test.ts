import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// These lists take the store they are kept in from their caller: the screens hand them the person's, never the browser's own.
const SCREENS = [
  'DashboardViewPage.tsx', 'QuickEditDialog.tsx', 'edit/StylePresets.tsx', 'edit/CopyToDashboardDialog.tsx', 'profiles/ProfilesView.tsx', 'funnel/TraceFunnel.tsx',
]
const LISTS = /\b(readStyle|writeStyle|readPanelClip|writePanelClip|stageCopy|readPresets|savePreset|deletePreset|readFilterPresets|saveFilterPreset|deleteFilterPreset|savedFunnels|saveFunnel|deleteFunnel)\(([A-Za-z.]+)/g

describe('the screens keep what a person typed under that person', () => {
  it.each(SCREENS)('%s', (file) => {
    const stores = [...readFileSync(new URL(`./${file}`, import.meta.url), 'utf8').matchAll(LISTS)].map((m) => m[2])
    expect(stores.length).toBeGreaterThan(0)
    expect(stores.filter((s) => s !== 'personStorage')).toEqual([])
  })
})
