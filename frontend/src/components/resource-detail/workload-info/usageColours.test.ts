import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'
import '@/i18n'
import WorkloadReplicasSection from './WorkloadReplicasSection'
import namespaceSource from '../NamespaceInfo.tsx?raw'

// the section's frame reads the cluster's features; the cards in it are the real ones
vi.mock('../PrometheusMetrics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../PrometheusMetrics')>()),
  PrometheusSection: ({ children }: { children: unknown }) => children,
}))

const view = { desired: 1, current: 1, ready: 1, updated: 1, available: 1 }
const draw = (pods: number) => {
  const results = Array.from({ length: pods }, (_, i) => ({ metric: { pod: `p${i}` }, value: 900 - i }))
  return renderToStaticMarkup(createElement(WorkloadReplicasSection, {
    isJob: false, isCronJob: false, isDaemonSet: false, isReplicaSet: false, replicaView: view, daemonSetStatus: { misscheduled: 0, unavailable: 0 },
    promWorkloadMetrics: { available: true, data: { cpu_per_pod: { available: true, results } } },
    getWorkloadMetric: (n: string) => (n === 'cpu' ? 5000 : n === 'memory' ? 64 * 1024 ** 3 : null),
  }))
}

describe('what a usage figure is coloured by', () => {
  it('gives a large total no warning or critical colour', () => {
    const html = draw(3)
    expect(html).not.toContain('text-fg-critical')
    expect(html).not.toContain('text-fg-warning')
    expect(html).not.toMatch(/bg-(fg|bg)-(critical|warning)/)
    expect(namespaceSource).toContain('label="CPU usage" value={getNsMetricValue(\'cpu\')!} unit="m" thresholds={null}')
    expect(namespaceSource).not.toContain('warn: 8, danger: 16')
  })
})

describe('the per-pod CPU list\'s limit', () => {
  it('says that only the busiest 200 are listed once it holds 200', () => {
    expect(draw(200)).toContain('data-testid="per-pod-cpu-limit"')
    expect(draw(199)).not.toContain('data-testid="per-pod-cpu-limit"')
  })
})

describe('the per-pod CPU bars', () => {
  it('say what they are drawn against, and read as millicores', () => {
    const html = draw(3)
    expect(html).toContain('Bars compare with the busiest pod.')
    expect(html).toContain('aria-valuetext="898m"')
  })
})
