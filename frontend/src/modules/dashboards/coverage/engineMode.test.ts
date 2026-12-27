import { describe, expect, it } from 'vitest'
import source from './CoveragePage.tsx?raw'

// Features that could not be read do not say the engine is off: its rules are asked, so they are never taken as all read.
describe('the coverage map when the features cannot be read', () => {
  it('asks the engine for its rules', () => {
    expect(source).toContain("const engine = features.isError || features.data?.alerting?.mode === 'c'")
  })
})
