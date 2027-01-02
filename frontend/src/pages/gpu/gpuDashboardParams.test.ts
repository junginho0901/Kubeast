import { describe, expect, it, vi } from 'vitest'
import { client } from '@/services/api/client'
import { gpuApi } from '@/services/api/gpu'
import dashboardHook from './gpu-dashboard/useGPUDashboardData.ts?raw'
import nodesHook from './gpu-nodes/useGPUNodesData.ts?raw'
import podsScreen from './GPUPods.tsx?raw'

// Only the GPU Dashboard asks for dra_publication, and only it does not say without_setup: the server lists
// ResourceSlices, and looks for the device plugins and time-slicing, for who shows them.
describe('GPU dashboard read', () => {
  it('asks for dra_publication when the caller shows it, and for no setup otherwise', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: {} })
    await gpuApi.getGPUDashboard(false, true)
    await gpuApi.getGPUDashboard()
    await gpuApi.getGPUDashboard(true)
    expect(get.mock.calls.map((c) => c[1])).toEqual([{ params: { dra_publication: 1 } }, { params: { without_setup: 1 } }, { params: { pods_only: 1 } }])
    expect(dashboardHook).toContain('api.getGPUDashboard(false, true)')
    expect(nodesHook).toContain('api.getGPUDashboard()')
    expect(podsScreen).toContain('api.getGPUDashboard(limited)')
  })
})
