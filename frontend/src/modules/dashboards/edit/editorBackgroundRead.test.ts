import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The full editor's side of a read behind the screen, read from the sources: the page hands the editor the version it
// holds changes on, shows the unreadable line only when it has nothing to show, and the editor says a newer save.

const read = (f: string) => readFileSync(join(__dirname, f), 'utf8')

describe('the editor page under a background read', () => {
  const page = read('DashboardEditPage.tsx')
  const editor = read('DashboardEditor.tsx')

  it('draws the held version, and the unreadable line only with nothing to draw', () => {
    expect(page).toContain('held && held.dashboard.metadata.id === id ? held : undefined')
    expect(page).toContain('mine ?? (gone ? undefined : one.data)')
    expect(page).not.toContain('one.isError || !one.data')
    expect(page).toContain('onHold={setHeld}')
  })

  it('holds while there are changes or an open window, and says a newer save', () => {
    expect(editor).toContain('const holding = dirty || panelEdit !== null || jsonOpen || saving || variableWindow')
    expect(editor).toContain('changedElsewhere(envelope, latest)')
    expect(editor).toContain('data-testid="editor-changed-elsewhere"')
    expect(editor).toMatch(/const readAgain = \(\) => \{[\s\S]*?onHold\?\.\(null\)/)
  })
})
