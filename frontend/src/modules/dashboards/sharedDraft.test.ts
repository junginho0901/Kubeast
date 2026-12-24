import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

// A panel that reads another panel's query reads it from the document on screen: the open draft while there is one.

describe('a shared query on the view', () => {
  it('is taken from the panels on screen, not the saved ones', () => {
    const calls = readFileSync(join(__dirname, 'DashboardViewPage.tsx'), 'utf8').split('\n').filter((l) => l.includes('withSharedQueries(') && !l.startsWith('import '))
    expect(calls.length).toBeGreaterThan(0)
    for (const line of calls) expect(line).not.toContain('d.spec.panels)')
  })
})
