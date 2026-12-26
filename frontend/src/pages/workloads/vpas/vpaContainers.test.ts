import { describe, expect, it } from 'vitest'
import { normalizeWatchVPAObject } from './vpaWatchNormalize'

// A live row reads as the list's: with several containers each target is named.
describe('a live VPA row', () => {
  it('names every container target of a live VPA row', () => {
    const row = normalizeWatchVPAObject({ metadata: { name: 'v', namespace: 'n' }, status: { recommendation: { containerRecommendations: [
      { containerName: 'proxy', target: { cpu: '10m' } }, { containerName: 'app', target: { cpu: '2' } },
    ] } } })
    expect(row.cpu_target).toBe('proxy 10m, app 2')
  })
})
