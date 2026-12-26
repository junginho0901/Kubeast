import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import type { Panel } from './model'
import { panelRequests, type PanelContext } from './queries'

// The shipped templates, as the screen sends them: a rate window of a minute holds one sample of a store scraped every
// minute and draws nothing.
const dir = new URL('../../../../services/dashboards-service-go/internal/templates/files/', import.meta.url)
const panels = readdirSync(dir).flatMap((f) => Object.values((JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { dashboard: { spec: { panels: Record<string, Panel> } } }).dashboard.spec.panels))
const rates = panels.filter((p) => p.queries?.some((q) => q.expr?.includes('$__rate_interval')))

describe('the rate window of the templates', () => {
  it.each([1, 3, 24])('is four minutes or more over %i hours, at every width', (hours) => {
    expect(rates).toHaveLength(18)
    for (const widthPx of [400, 900, 1600]) {
      const ctx = { fromMs: 0, toMs: hours * 3_600_000, widthPx, cluster: 'c', scope: { variables: [], fromMs: 0, toMs: hours * 3_600_000 } } as unknown as PanelContext
      for (const p of rates) {
        for (const r of panelRequests(p, ctx)) {
          if (r.kind !== 'prometheus') throw new Error(r.kind)
          const windows = [...r.expr.matchAll(/\[(\d+)m(\d+)s\]/g)].map((m) => Number(m[1]) * 60 + Number(m[2]))
          expect(windows.length, r.expr).toBeGreaterThan(0)
          expect(Math.min(...windows), r.expr).toBeGreaterThanOrEqual(240)
        }
      }
    }
  })
})
