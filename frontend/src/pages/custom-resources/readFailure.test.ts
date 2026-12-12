import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (p: string) => readFileSync(join(__dirname, p), 'utf8')

describe('the CRD list that could not be read says so, with its reason and a retry, in the table and to the chat', () => {
  it('hands its read error and a retry to the empty row, under the segment its list is stored by', () => {
    const s = src('CustomResourceDefinitions.tsx')
    expect(s).toContain('error: crdsError, refetch: readAgain')
    expect(s).toContain('resource="crds"')
    expect(s).toContain('onRetry={() => void readAgain()}')
  })
  it('the instance list keeps the list status line, which already speaks for its segment', () => {
    expect(src('CustomResourceInstances.tsx')).not.toContain('instancesError')
  })
})
