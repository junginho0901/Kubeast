import type { ComponentType } from 'react'

import type { PanelProps } from './common'
import TimeseriesPanel from './GatedTimeseriesPanel'
import StatPanel from './StatPanel'
import GaugePanel from './GaugePanel'
import BarGaugePanel from './BarGaugePanel'
import TablePanel from './TablePanel'
import LogsPanel from './LogsPanel'
import TextPanel from './TextPanel'
import TracesPanel from './TracesPanel'
import HeatmapPanel from './HeatmapPanel'
import HistogramPanel from './HistogramPanel'
import BarChartPanel from './BarChartPanel'
import PieChartPanel from './PieChartPanel'
import StateTimelinePanel from './StateTimelinePanel'
import StatusHistoryPanel from './StatusHistoryPanel'
import TrendPanel from './TrendPanel'
import XYChartPanel from './XYChartPanel'
import CandlestickPanel from './CandlestickPanel'
import DatagridPanel from './DatagridPanel'
import AlertListPanel from './AlertListPanel'
import DashListPanel from './DashListPanel'
import AnnoListPanel from './AnnoListPanel'
import IssuesPanel from './IssuesPanel'
import NodeGraphPanel from './NodeGraphPanel'
import BoxPlotPanel from './BoxPlotPanel'
import HostMapPanel from './HostMapPanel'
import NativeHistogramPanel from './NativeHistogramPanel'
import FlameGraphPanel from './FlameGraphPanel'
import CanvasPanel from './CanvasPanel'
import GeomapPanel from './GeomapPanel'
import SloPanel from './SloPanel'

/** The body each drawn kind draws its answer with: the dashboard's panels and the editor's suggestions use the same ones. */
export const PANEL_BODIES: Record<string, ComponentType<PanelProps>> = {
  timeseries: TimeseriesPanel,
  stat: StatPanel,
  gauge: GaugePanel,
  bargauge: BarGaugePanel,
  table: TablePanel,
  logs: LogsPanel,
  text: TextPanel,
  traces: TracesPanel,
  heatmap: HeatmapPanel,
  histogram: HistogramPanel,
  barchart: BarChartPanel,
  piechart: PieChartPanel,
  'state-timeline': StateTimelinePanel,
  'status-history': StatusHistoryPanel,
  trend: TrendPanel,
  xychart: XYChartPanel,
  candlestick: CandlestickPanel,
  datagrid: DatagridPanel,
  alertlist: AlertListPanel,
  dashlist: DashListPanel,
  annolist: AnnoListPanel,
  nodeGraph: NodeGraphPanel,
  issues: IssuesPanel,
  boxplot: BoxPlotPanel,
  hostmap: HostMapPanel,
  nativehistogram: NativeHistogramPanel,
  flamegraph: FlameGraphPanel,
  canvas: CanvasPanel,
  geomap: GeomapPanel,
  slo: SloPanel,
}
