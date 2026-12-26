import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { ONE_CLICK_KINDS } from './panels/oneClick'
import { DRAWN_KINDS } from './model'

// The lines that join the view page to the parts tested alone (the page has no render test): each says a call the page
// must make. A line taken out or turned back fails one of them.
const source = (file: string): string => readFileSync(join(__dirname, file), 'utf8')
const page = source('DashboardViewPage.tsx')

describe('the view page and the panel menu', () => {
  it('the alert rule draft gets its save part with alerting.mode b alone, on every draft window the page draws', () => {
    const windows = page.match(/<RuleDraftDialog [^\n]*\/>/g) ?? []
    expect(windows.length).toBeGreaterThan(0)
    for (const line of windows) expect(line).toContain("save={clusterFeatures?.alerting?.mode === 'b'}")
  })

  it('Time settings: the menu item opens the window, and the panel is drawn with the viewer\'s own time laid over it', () => {
    expect(page).toMatch(/timeSettings: \(\) => setTimeOf\(name\)/)
    expect(page).toMatch(/withPanelTime\(withQuick\(/)
    expect(page).toMatch(/<PanelTimeDialog/)
    expect(source('PanelMenu.tsx')).toMatch(/actions\.timeSettings && <MenuItem[^\n]*panel-menu-time/)
  })

  it('New library panel: offered in the edit mode to a panel that is not a library panel, and opens the library part of the editor', () => {
    expect(page).toMatch(/editing && mayWrite && !large && spec\.panels\[name\] && !spec\.panels\[name\]\.libraryPanel \? \{ newLibraryPanel:/)
    expect(page).toMatch(/\[data-testid="library-section"\]/)
    expect(source('PanelMenu.tsx')).toMatch(/actions\.newLibraryPanel && <MenuItem[^\n]*panel-menu-new-library/)
  })

  it('the enlarged window fills the window, with its own crosshair group', () => {
    expect(page).toMatch(/<Dialog\s+size="full"\s+title=\{t\('dashboards\.panel\.enlargedTitle'/)
    expect(source('../../components/ui/Dialog.tsx')).toMatch(/full: 'max-w-\[calc\(100vw-2rem\)\]'/)
    expect(page).toMatch(/syncKey=\{large && syncKey \? `\$\{syncKey\}:enlarged` : syncKey\}/)
  })

  it('the enlarged window splits a time series by the address\'s fanout, each cell the panel narrowed to its part', () => {
    expect(page).toMatch(/const fan = fanModeOf\(params\.get\('fanout'\)\)/)
    expect(page).toMatch(/narrow: \(r\) => narrowTo\(r, fan, c\.key\)/)
    expect(source('PanelFrame.tsx')).toMatch(/const result = narrow \? narrow\(drawnResult\) : drawnResult/)
  })

  it('the keys run the handlers the page has for them', () => {
    expect(page).toMatch(/duplicatePanel: \(\) => \{[^\n]*duplicatePanelIn/)
    expect(page).toMatch(/removePanel: \(\) => \{[^\n]*deletePanel\(n\)/)
    expect(page).toMatch(/pastePanel: \(\) => pastePanel\(\)/)
    expect(page).toMatch(/zoomIn: \(\) => moveRange\(zoomedIn\)/)
    expect(page).toMatch(/expandRows: \(\) => setFolded\(/)
    expect(page).toMatch(/copyTime: \(\) => \{ if \(resolved\) void navigator\.clipboard\?\.writeText\(rangeClip\(resolved\)\) \}/)
    expect(page).toMatch(/pasteTime: \(\) => \{ void navigator\.clipboard\?\.readText\?\.\(\)\.then\(\(text\) => \{ const r = parseRangeClip\(text\); if \(r\) moveRange\(\(\) => r\)/)
    expect(page).toMatch(/dashSettings: \(\) => navigate\(`\/dashboards\/\$\{encodeURIComponent\(d\.metadata\.id \?\? ''\)\}\/edit`\)/)
    // the three time keys are left out where the dashboard hides its time picker
    expect(page).toMatch(/\.\.\.\(spec\.hideTimePicker \? \{\} : \{\s+shiftBack:/)
  })

  it('the table of values and the Panel JSON are in the frame', () => {
    const frame = source('PanelFrame.tsx')
    expect(frame).toMatch(/canTable=\{hasTableView\(panel\.kind\)\}/)
    expect(frame).toMatch(/panelJson=\{panelJsonOf\(panel\)\}/)
  })

  it('the editor offers the one-click switch for each kind that follows it', () => {
    expect(source('edit/panel/OptionsPane.tsx')).toMatch(/const oneClickKind = ONE_CLICK_KINDS\.includes\(form\.kind\)/)
    for (const k of ['timeseries', 'table', 'barchart', 'piechart', 'state-timeline', 'status-history', 'trend', 'xychart', 'candlestick', 'heatmap', 'histogram', 'geomap', 'canvas']) expect(ONE_CLICK_KINDS).toContain(k)
    for (const k of ONE_CLICK_KINDS) expect((DRAWN_KINDS as readonly string[]).includes(k)).toBe(true)
    for (const k of ['stat', 'gauge', 'bargauge', 'text', 'logs']) expect(ONE_CLICK_KINDS).not.toContain(k)
  })

  it('every drawing that opens a click menu is a kind with the switch', () => {
    const using = ['XYChartPanel', 'CanvasPanel', 'HeatmapPanel', 'StateTimelinePanel', 'HistogramPanel', 'TrendPanel', 'StatusHistoryPanel', 'BarChartPanel', 'CandlestickPanel', 'GeomapPanel']
    const kinds = ['xychart', 'canvas', 'heatmap', 'state-timeline', 'histogram', 'trend', 'status-history', 'barchart', 'candlestick', 'geomap']
    using.forEach((file, i) => {
      expect(source(`panels/${file}.tsx`)).toMatch(/useClickMenu\(/)
      expect(ONE_CLICK_KINDS).toContain(kinds[i])
    })
  })
})
