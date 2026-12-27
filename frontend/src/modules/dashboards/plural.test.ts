import { describe, expect, it } from 'vitest'
import i18n from '@/i18n'
import './strings'
import { runChecks } from './ai/answer/checks'

// The entries that count something and say it in the singular at 1
const KEYS = [
  'clusterHygiene.pods',
  'volumeattachments.matchCount',
  'aiChat.plan.checkedOnly',
  'namespaces.matchCount',
  'helmReleases.matchCount',
  'dashboards.appMap.self',
  'dashboards.appMap.conn.count',
  'dashboards.appMap.conn.unplaced',
  'dashboards.appMap.zones.moreNodes',
  'dashboards.appMap.zones.morePods',
  'dashboards.alertEnrich.eventsCut',
  'dashboards.alertEnrich.eventCount',
  'dashboards.quick.adhocWord',
  'dashboards.analysis.reads',
  'dashboards.analysis.bandsSummary',
  'dashboards.ai.dropped',
  'dashboards.ai.viewKept',
  'dashboards.view.repeatMore',
  'dashboards.variables.manyValues',
  'dashboards.variables.cutShown',
  'dashboards.variables.cutAll',
  'dashboards.nativeHistogram.barsSummary',
  'dashboards.nativeHistogram.zero',
  'dashboards.nativeHistogram.undrawn',
  'dashboards.panel.clustersAdded',
  'dashboards.chart.valuesCut',
  'dashboards.chart.bars',
  'dashboards.chart.pie',
  'dashboards.chart.historyRow',
  'dashboards.chart.candles',
  'dashboards.traces.matches',
  'dashboards.traces.truncated',
  'dashboards.traces.truncatedFile',
  'dashboards.traces.attributesCut',
  'dashboards.traces.compare.caption',
  'dashboards.traces.files.cutTraces',
  'dashboards.traces.deps.caption',
  'dashboards.why.more',
  'dashboards.alerts.btNoneCut',
  'dashboards.alerts.btMore',
  'dashboards.alerts.btNoData',
  'dashboards.fanout.more',
  'dashboards.signal.drilldown.redMore',
  'dashboards.annotations.summary',
  'dashboards.edit.wb.costPoints',
  'dashboards.edit.variables.groupUse',
  'dashboards.boxplot.row',
  'dashboards.boxplot.more',
  'dashboards.serviceDetail.namesCut',
  'dashboards.coverage.rules',
  'dashboards.hostmap.summary',
  'dashboards.hostmap.more',
  'dashboards.profiles.splitCut',
  'dashboards.profiles.namesCut',
  'dashboards.profiles.chartLanesCut',
  'dashboards.profiles.chartBarsCut',
  'dashboards.profiles.chartLane',
  'dashboards.profiles.chartBarCount',
  'dashboards.profiles.chartBarsOutside',
  'dashboards.profiles.chartLevelsCut',
  'dashboards.profiles.cut',
  'dashboards.profiles.nodesCut',
  'dashboards.profiles.summary',
  'dashboards.profiles.more',
  'dashboards.profiles.tableMore',
  'dashboards.flame.summary',
  'dashboards.flame.more',
  'dashboards.flame.rest',
  'dashboards.canvas.summary',
  'dashboards.canvas.more',
  'dashboards.geomap.summary',
  'dashboards.geomap.more',
  'dashboards.geomap.legendBase',
  'dashboards.geomap.legendFrom',
  'dashboards.geomap.linesCut',
  'dashboards.lists.graph.foundCount',
  'dashboards.lists.graph.numbersHidden',
  'dashboards.lists.graph.edgeRequests',
  'dashboards.logView.pinsFull',
  'dashboards.logView.density.error',
  'dashboards.logView.density.warn',
  'dashboards.logView.density.other',
  'dashboards.logView.clearPicks',
  'dashboards.logView.fieldStatsOf',
  'dashboards.logView.fieldStatsMore',
  'dashboards.logView.patternsTruncated',
  'dashboards.logView.patternsTruncatedOf',
  'dashboards.logView.patternLinesCut',
  'dashboards.aiChecks.logsTruncated',
  'dashboards.aiCard.tracesAtLimit',
]

describe('English singular', () => {
  const t = i18n.getFixedT('en')

  it('says one proposal was not applied, and proposals otherwise', () => {
    expect(t('dashboards.ai.dropped', { count: 1 })).toBe('1 proposal was not applied (refused by the checks, or in a field you changed meanwhile).')
    expect(t('dashboards.ai.dropped', { count: 2 })).toBe('2 proposals were not applied (refused by the checks, or in a field you changed meanwhile).')
  })

  it('says one line was read when the answer was cut at one', async () => {
    const [finding] = (await runChecks({ store: 'loki', query: '{a="b"}', logs: { count: 1, truncated: true } })).findings
    expect(t(`dashboards.aiChecks.${finding.code}`, finding.params)).toBe('Only the most recent 1 line was read.')
  })

  it('holds a singular entry for every one of them', () => {
    expect(KEYS.filter((k) => !i18n.exists(`${k}_one`, { lng: 'en', fallbackLng: false }))).toEqual([])
  })
})
