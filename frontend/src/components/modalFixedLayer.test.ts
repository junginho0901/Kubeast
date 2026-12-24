import { describe, expect, it } from 'vitest'
import { tagsOf } from '@/testing/sourceTags'

// A window opened over another takes its layer from the modal stack (1200, then 10 more for each window above).
// A fixed layer under that base, like the 70 the Stores dialogs once passed, drew the window behind the one it was
// opened from. A fixed layer is for opening above the stack (the floating chat sits at 1300), never under it.
const STACK_BASE = 1200
// every way a screen opens a window, by the old names and by the parts'
const WINDOWS = ['ModalOverlay', 'ModalFrame', 'DialogOverlay', 'Dialog', 'AlertDialog', 'ConfirmDialog', 'SidePanel']
const sources = import.meta.glob('/src/**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

describe('windows over windows', () => {
  it('no screen gives a window a fixed layer under the stack base', () => {
    const low: string[] = []
    let windows = 0
    for (const [file, src] of Object.entries(sources)) {
      windows += tagsOf(src, WINDOWS).length
      for (const m of src.matchAll(/\bzIndex=\{(\d+)\}/g)) {
        if (Number(m[1]) < STACK_BASE) low.push(`${file}: zIndex={${m[1]}}`)
      }
    }
    expect(low).toEqual([])
    expect(windows, 'windows were read').toBeGreaterThan(30)
  })

  it('the Stores dialogs follow the stack', () => {
    const src = sources['/src/pages/admin/ClusterStores.tsx']
    expect(src).toBeTruthy()
    expect(src).not.toMatch(/\bzIndex=/)
  })
})
