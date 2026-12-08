import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (p: string) => readFileSync(join(__dirname, p), 'utf8')

describe('a custom-resource list that could not be read says so, with its reason and a retry, in the table and to the chat', () => {
  it('the CRD list hands its read error and a retry to the empty row', () => {
    const s = src('CustomResourceDefinitions.tsx')
    expect(s).toContain('error: crdsError, refetch: readAgain')
    expect(s).toContain('error={Array.isArray(crds) ? undefined : crdsError} onRetry={() => void readAgain()}')
  })
  it('so does the instance list', () => {
    const s = src('CustomResourceInstances.tsx')
    expect(s).toContain('error: instancesError, refetch: readAgain')
    expect(s).toContain('error={instanceList ? undefined : instancesError} onRetry={() => void readAgain()}')
  })
})
