import { describe, expect, it } from 'vitest'
import type { HelmReleaseSummary } from '@/services/api'
import { sortReleases } from './releaseHelpers'

const rows = ['0.10.0', '0.9.1', '0.9.0'].map((v) => ({ name: v, chartVersion: v, appVersion: v }) as HelmReleaseSummary)

describe('the version columns of the release list', () => {
  it.each(['chartVersion', 'appVersion'] as const)('%s sorts by number, so 0.10.0 comes after 0.9.1', (key) => {
    expect(sortReleases(rows, key, 'asc').map((r) => r[key])).toEqual(['0.9.0', '0.9.1', '0.10.0'])
    expect(sortReleases(rows, key, 'desc').map((r) => r[key])).toEqual(['0.10.0', '0.9.1', '0.9.0'])
  })
})
