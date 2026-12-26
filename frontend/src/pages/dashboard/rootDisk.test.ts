import { describe, expect, it } from 'vitest'
import ko from '@/i18n/locales/ko.json'
import clusterSource from './PrometheusClusterMetrics.tsx?raw'
import nodeSource from '@/components/resource-detail/node-info/NodePrometheusMetrics.tsx?raw'

// The figure is the root filesystem's (mountpoint="/"), so its name says so: a full data disk is not in it.
describe('the disk figure', () => {
  it('is named the root disk', () => {
    expect(clusterSource).toContain("t('dashboard.disk', 'Root disk')")
    expect(nodeSource).toContain('label="Root disk usage"')
    expect((ko as { dashboard: { disk: string } }).dashboard.disk).toBe('루트 디스크')
    expect((ko as unknown as { detail: Record<string, string> }).detail['Root disk usage']).toBe('루트 디스크 사용량')
  })
})
