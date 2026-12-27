import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))

import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import { useShownZone } from '../zoneTime'
import { storeFacts } from './facts'
import { noteBody } from './noteRequest'
import { explainBody, type ExplainInput } from './useViewAssist'

// What each place that asks the AI help sends of what the screen knows.

const input: ExplainInput = {
  cluster: 'c1', dashboardId: 'd1', title: 'Lines', time: { from: 'now-1h', to: 'now' }, timeZone: 'Asia/Seoul',
  panel: { kind: 'logs', title: 'Lines', queries: [{ refId: 'A', store: 'loki', expr: '{app="a"}' }] } as never,
  ctx: { cluster: 'c1', fromMs: 0, toMs: 3_600_000, scope: { variables: [], values: {} } as never, range: { from: 'now-1h', to: 'now' } } as never,
}

describe('what the AI help is told', () => {
  it('of a panel on the view: the zone and the counts it drew', () => {
    expect(explainBody({ ...input, shown: { log_lines: 40, series: 0 } }).facts).toEqual({ time_zone: 'Asia/Seoul', drawn: { log_lines: 40 } })
    expect(explainBody(input).facts).toEqual({ time_zone: 'Asia/Seoul' })
  })

  it('of a one-press note: the zone times are drawn in', () => {
    expect(noteBody({ task: 'explain_log_line', note: {}, dashboardId: '', lang: 'en', timeZone: 'utc' }).facts).toEqual({ time_zone: 'UTC' })
  })

  it('of a one-press note of a screen that names no zone: the zone the page draws its times in, not the browser’s', () => {
    fakeRender(() => useShownZone('utc'))
    expect(noteBody({ task: 'explain_log_line', note: {}, dashboardId: '', lang: 'en' }).facts).toEqual({ time_zone: 'UTC' })
    fakeUnmount()
  })

  it('of the stores: the kind, and that a trace store answers no metrics query', () => {
    const obs = { metrics: { state: 'on' }, logs: { state: 'off', stores: [] }, traces: { state: 'on', stores: ['jaeger'], metricsQuery: false } } as never
    expect(storeFacts(obs)).toEqual([{ signal: 'metrics', kind: 'prometheus' }, { signal: 'traces', kind: 'jaeger', metrics_query: false }])
  })

  it('goes out through one place, so no screen is left without the retry an older server needs', () => {
    const root = fileURLToPath(new URL('../../..', import.meta.url))
    const senders: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.tsx?$/.test(name) && !name.includes('.test.') && readFileSync(path, 'utf8').includes("'/ai/screen-assist'")) senders.push(relative(root, path))
      }
    }
    walk(root)
    // the view bar is wired with its own change (N9)
    expect(senders.sort()).toEqual(['modules/dashboards/ai/postAssist.ts', 'modules/dashboards/ai/useViewActions.ts'])
  })
})
