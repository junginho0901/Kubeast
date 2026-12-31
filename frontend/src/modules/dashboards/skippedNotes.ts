import type { TFunction } from 'i18next'

import type { PanelRequest } from './queries'

/** The lines for the requests not sent: each reason, the store or the variable named where it says them. */
export function skippedNotes(t: TFunction, requests: PanelRequest[]): string[] {
  const notes: string[] = []
  const SKIPPED: Record<string, string> = {
    store: 'dashboards.panel.skippedStore',
    logqlMetric: 'dashboards.panel.skippedLogqlMetric',
    logQuery: 'dashboards.panel.skippedLogQuery',
    logsqlStats: 'dashboards.panel.skippedLogsqlStats',
    logsqlLines: 'dashboards.panel.skippedLogsqlLines',
    logStore: 'dashboards.panel.skippedLogStore',
    storeUnreadable: 'dashboards.panel.skippedStoreUnreadable',
    storeOff: 'dashboards.panel.skippedStoreOff',
    traceStore: 'dashboards.panel.skippedTraceStore',
    traceSearch: 'dashboards.panel.skippedTraceSearch',
    traceMetric: 'dashboards.panel.skippedTraceMetric',
    traceId: 'dashboards.panel.skippedTraceId',
    textboxValue: 'dashboards.panel.skippedTextbox',
    variableUnread: 'dashboards.panel.skippedVariableUnread',
    variableUnchosen: 'dashboards.panel.skippedVariableUnchosen',
    variableNoOptions: 'dashboards.panel.skippedVariableNoOptions',
    empty: 'dashboards.panel.skippedEmpty',
    sourceMissing: 'dashboards.panel.skippedSourceMissing',
    multiCluster: 'dashboards.panel.skippedMultiCluster',
  }
  for (const r of requests) {
    if (r.kind !== 'skipped') continue
    notes.push(t(SKIPPED[r.reason] ?? SKIPPED.empty, { refId: r.refId, store: r.store, variable: r.variable, installed: r.installed }))
  }
  return notes
}
