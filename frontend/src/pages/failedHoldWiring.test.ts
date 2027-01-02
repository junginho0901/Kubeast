import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// A list whose rows per page come from its height and sit in its read's key holds that count while the read fails
// (alerts/useFailedHold.ts): the failure line changes the height, so without it a failed read asks again with another
// count, and again. The hook's own test cannot see a screen that stops calling it, so each screen's call is pinned here.
const read = (file: string) => readFileSync(join(process.cwd(), 'src', file), 'utf8')

describe('lists keyed by their height hold the row count while the read fails', () => {
  it.each([
    ['pages/alerts/AlertInbox.tsx', /settle\(!!error, isFetching\)/],
    ['pages/AdminAudit.tsx', /settle\(!!listError, isFetching\)/],
    ['pages/admin/Investigations.tsx', /settle\(!!listError, isFetching\)/],
    ['pages/admin/SessionRecordings.tsx', /settle\(!!listError, isFetching\)/],
    ['pages/workloads/Pods.tsx', /settle\(!!pageError, isFetching\)/],
  ])('%s calls settle on its read error and uses the held count', (file, settle) => {
    const src = read(file)
    expect(src).toMatch(settle)
    expect(src).toMatch(/const \{ perPage: rowsPerPage, settle \} = useFailedHold\(\w+\)/)
  })
})
