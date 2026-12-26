import { describe, expect, it, vi } from 'vitest'
import { client } from '@/services/api/client'
import { gpuApi } from '@/services/api/gpu'
import dashboardHook from './gpu-dashboard/useGPUDashboardData.ts?raw'

// Only the GPU Dashboard asks for dra_publication: the server lists ResourceSlices for who shows it.
describe('GPU dashboard read', () => {
  it('asks for dra_publication when the caller shows it, and not otherwise', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: {} })
    await gpuApi.getGPUDashboard(false, true)
    await gpuApi.getGPUDashboard()
    await gpuApi.getGPUDashboard(true)
    expect(get.mock.calls.map((c) => c[1])).toEqual([{ params: { dra_publication: 1 } }, undefined, { params: { pods_only: 1 } }])
    expect(dashboardHook).toContain('api.getGPUDashboard(false, true)')
  })
})
