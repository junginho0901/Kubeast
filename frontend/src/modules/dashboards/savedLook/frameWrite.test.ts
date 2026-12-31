import './frameMocks'

import { writeFileSync } from 'node:fs'
import { describe, it, vi } from 'vitest'

import { frameText } from './frame'

// Writes baseline/frame.txt again, only when asked.
describe.skipIf(process.env.KUBEAST_WRITE_SAVED_LOOK !== '1')('writing the saved title rows', () => {
  it('writes them', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 0, 15, 1, 0, 0))
    writeFileSync('src/modules/dashboards/savedLook/baseline/frame.txt', await frameText())
  }, 60_000)
})
