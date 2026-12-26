import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The editor is Monaco, which the unit tests do not draw: the wiring is read from the source.
const tab = readFileSync(new URL('./ValuesTab.tsx', import.meta.url), 'utf8')
const page = readFileSync(new URL('../ReleaseDetail.tsx', import.meta.url), 'utf8')

describe('a release with subcharts', () => {
  it('gets them from the release the page has read, without a read of its own', () => {
    expect(page).toContain('subcharts={rel.subcharts}')
    expect(tab).not.toContain('getRelease')
  })

  it('is told as the edit starts and keeps Preview off', () => {
    expect(tab).toContain('data-testid="helm-values-subcharts"')
    expect(tab).toContain('disabled={refused || draft === current || previewing}')
  })
})
