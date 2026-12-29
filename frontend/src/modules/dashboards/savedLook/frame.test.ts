import './frameMocks'

import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'

import { frameText } from './frame'

it('keeps the title row of a panel as it is', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 1, 0, 0))
  expect((await frameText()).split('\n')).toEqual(readFileSync('src/modules/dashboards/savedLook/baseline/frame.txt', 'utf8').split('\n'))
}, 60_000)
