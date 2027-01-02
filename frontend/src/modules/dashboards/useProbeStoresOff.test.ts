import { afterEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({
  logs: 'unknown' as string,
  traces: 'unknown' as string,
  args: [] as unknown[][],
  out: null as null | { logs: boolean; traces: boolean },
}))

vi.mock('@/hooks/useObsSources', () => ({
  useObsSources: (...args: unknown[]) => { seen.args.push(args); return { logs: { state: seen.logs, names: { namespace: 'n', pod: 'p', container: 'c' } }, traces: { state: seen.traces } } },
}))

import { createElement } from 'react'
import { mount, type Mounted } from '@/testing/renderTest'
import { useProbeStoresOff } from './useProbeStoresOff'

// A data condition probes only a store the cluster has said is there: the log and trace stores of a cluster whose features are
// not in yet (a dashboard with no variables is ready before them), not readable, or without the store, are not probed. The
// hook asks for no Prometheus status: the view page reads nothing more of the cluster for it (viewMenuWiring.test.ts).

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.logs = 'unknown'
  seen.traces = 'unknown'
  seen.args = []
  seen.out = null
})

function Probe() {
  seen.out = useProbeStoresOff('kind-a')
  return null
}
const read = async () => {
  mounted = await mount(createElement(Probe))
  await mounted.settle()
  const out = seen.out
  await mounted.unmount()
  mounted = null
  return out
}

describe('the stores a data condition does not probe', () => {
  it('are those the cluster has not said it has: before its features are in, or when it has none', async () => {
    expect(await read()).toMatchObject({ logs: true, traces: true })
    seen.logs = 'off'
    seen.traces = 'off'
    expect(await read()).toMatchObject({ logs: true, traces: true })
  })

  it('leave a store free once the cluster says it is there, each apart from the other', async () => {
    seen.logs = 'on'
    expect(await read()).toMatchObject({ logs: false, traces: true })
    seen.logs = 'off'
    seen.traces = 'on'
    expect(await read()).toMatchObject({ logs: true, traces: false })
  })

  it('ask for the cluster\'s sources without its Prometheus status', async () => {
    await read()
    expect(seen.args[0]).toEqual(['kind-a', { metrics: false }])
  })
})
