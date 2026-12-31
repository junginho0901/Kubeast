import { useId, useRef, useState } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { Menu, MenuDivider, MenuItem, MenuLabel } from '@/components/ui/Menu'
import { useTranslation } from 'react-i18next'
import { EllipsisVertical } from '@/components/ui/icons'

import RuleDraftMenuItem from './alerts/RuleDraftMenuItem'
import { QUICK_KEYS, type QuickKey } from './quickView'
import type { PanelContext } from './queries'
import type { Link } from './model'

// What the view lets a panel's menu do, each a function of the view's state (the address, the edit mode, the floating
// chat); a missing one leaves its item out.
export interface PanelActions {
  // the panel's own links with the variables and time written in; none on the editor, the enlarged and the embedded view
  links?: { list: Link[]; cluster: string }
  // the panel opened large (a modal over the dashboard)
  enlarge?: () => void
  // the panel's editor (the view's edit mode)
  edit?: () => void
  // goes to an Explore address (what the "p x" key does with the menu's Explore item)
  openExplore?: (to: string) => void
  // the panel's editor with its suggested chart kinds open (offered on the panel when the answer fits no number kind)
  suggest?: () => void
  // the address of the dashboard on this panel, with the range and variables as they are, to the clipboard
  copyLink?: () => void
  // the floating chat opened with this panel as what it is asked about
  ask?: () => void
  // the AI's explanation of the panel (one request, made when it is opened)
  // read: what the panel's frame knows of the stores, which its queries are written with
  explain?: (fromDefault?: readonly string[], read?: Pick<PanelContext, 'filterLabels' | 'logStore' | 'traceStore'>) => void
  // the panel's editor opened with the AI help's fix run on what the preview shows (an error or an empty block)
  fix?: () => void
  // a span dragged on a drawing's time axis
  zoom?: (fromMs: number, toMs: number) => void
  // the address state a heatmap keeps its chosen area in (key hm.<panel name>): the text now in the address, and the way to write or take it out
  area?: { value: string | null; set: (text: string | null) => void }
  // the panel's look to the browser's clipboard of styles; paste writes it over this panel (the edit mode only); presets opens the named ones
  copyStyle?: () => void
  pasteStyle?: () => void
  presets?: () => void
  // the whole panel to the browser's clipboard, for another dashboard's edit mode to paste
  copyPanel?: () => void
  // the panel's own relative time and shift, for the person looking (not saved)
  timeSettings?: () => void
  // the edit mode only: the panel editor, at its library part, where the panel is made a library panel
  newLibraryPanel?: () => void
  // an alert rule draft from the panel's query: the cluster it reads and what opens the draft window; the line shows only once its sources are known
  ruleDraft?: { cluster: string; open: () => void }
  // the filters applied to this panel's reads (named variables and ad hoc filters), as a mark on its header with the words that say which
  filterBadge?: { count: number; text: string }
  // quick toggles for the person looking (not saved): what the panel draws now for each, and a key turned over
  quick?: { value: (key: QuickKey) => boolean; toggle: (key: QuickKey) => void }
  // the small window for the panel's unit, range and thresholds, saved into the dashboard (offered only to a person who may change it)
  quickEdit?: () => void
  // why the item is there and off (a library panel is changed in the library), with the words that say so
  quickEditBlocked?: string
  // this panel left out of the ad hoc filters, for the person looking (not offered where the dashboard itself leaves it out)
  adhoc?: { off: boolean; toggle: () => void }
  // the panel as a PNG or a one-page PDF of what is drawn (reads nothing)
  picture?: (format: 'png' | 'pdf') => void
  // a logs panel's line: its address by the line's time (no text, no value), and the time the open address names
  lineLink?: (ts: string) => string | null
  focusLine?: string
  // a table's rows: the dashboard's variables for its links and for a click that sets one (the view only)
  rowEnv?: import('./panels/common').RowEnv
  // the dashboard's annotations, which a time series panel marks on its time axis
  annotations?: import('./annotations').AnnotationMark[]
  // the analyses of a time series panel (the view gives `ask`; the frame adds the others, which need the series it holds):
  // the range comparison and the trend card open a window, the bands switch on and off; none for a panel with nothing to analyse
  analysis?: {
    ask: (text: string) => void
    compare?: () => void
    bands?: { on: boolean; toggle: () => void }
    trend?: () => void
    // one series of the panel against the rest it draws
    versus?: () => void
    // the health strip under a panel with threshold steps: shown or hidden
    health?: { on: boolean; toggle: () => void }
  }
}

interface Props {
  label: string
  tableView: boolean
  canTable: boolean
  showQueries: boolean
  onTable: () => void
  onQueries: () => void
  // Explore's address of the panel's query; none leaves the item off
  explore: string | null
  // why Explore opens nothing (the item is there, off, with the reason under it)
  exploreBlocked?: string
  // writes the answer as CSV; none (an answer with nothing to write) leaves the item off
  onCsv: (() => void) | null
  actions: PanelActions
}

// the list's arrows stay in the list
const MOVES = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End'])
// px-4: a row inside a group is not the menu's own child, which is what gets that inset
const ROW = 'min-h-7 px-4 py-1'

// The panel's menu: its actions on the shared Menu, drawn on the page rather than inside the panel, whose card clips what is past its edge.
export default function PanelMenu({ label, tableView, canTable, showQueries, onTable, onQueries, explore, exploreBlocked, onCsv, actions }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [startAt, setStartAt] = useState<'first' | 'last'>('first')
  const button = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  return (
    <div onKeyDown={(e) => { if (open && MOVES.has(e.key)) e.stopPropagation() }}>
      <IconButton
        ref={button}
        size="tiny"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => { setStartAt('first'); setOpen((v) => !v) }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          setStartAt(e.key === 'ArrowUp' ? 'last' : 'first')
          setOpen(true)
        }}
        data-testid="panel-menu"
        icon={<EllipsisVertical aria-hidden className="h-4 w-4" />}
      />
      {open && (
        <Menu id={menuId} aria-label={label} anchorRef={button} align="end" startAt={startAt} onClose={(back) => { if (back) button.current?.focus({ preventScroll: true }); setOpen(false) }} className="w-56" testId="panel-menu-list">
          {actions.enlarge && <MenuItem className={ROW} onSelect={actions.enlarge} testId="panel-menu-enlarge">{t('dashboards.panel.enlarge')}</MenuItem>}
          {actions.edit && <MenuItem className={ROW} onSelect={actions.edit} testId="panel-menu-edit">{t('dashboards.panel.editPanel')}</MenuItem>}
          <MenuItem className={ROW} onSelect={onQueries} testId="panel-menu-queries">{showQueries ? t('dashboards.panel.hideQueries') : t('dashboards.panel.showQueries')}</MenuItem>
          {canTable && <MenuItem className={ROW} onSelect={onTable} testId="panel-menu-table">{tableView ? t('dashboards.panel.showChart') : t('dashboards.panel.showTable')}</MenuItem>}
          {actions.timeSettings && <MenuItem className={ROW} onSelect={actions.timeSettings} testId="panel-menu-time">{t('dashboards.panel.timeSettings')}</MenuItem>}
          {explore && !exploreBlocked && <MenuItem to={explore} className={ROW} testId="panel-menu-explore">{t('dashboards.panel.openInExplore')}</MenuItem>}
          {explore && exploreBlocked && (
            <MenuItem disabled reason={exploreBlocked} className={ROW} testId="panel-menu-explore-blocked">{t('dashboards.panel.openInExplore')}</MenuItem>
          )}
          {actions.copyStyle && <MenuItem className={ROW} onSelect={actions.copyStyle} testId="panel-menu-copy-style">{t('dashboards.panel.copyStyle')}</MenuItem>}
          {actions.pasteStyle && <MenuItem className={ROW} onSelect={actions.pasteStyle} testId="panel-menu-paste-style">{t('dashboards.panel.pasteStyle')}</MenuItem>}
          {actions.presets && <MenuItem className={ROW} onSelect={actions.presets} testId="panel-menu-presets">{t('dashboards.panel.stylePresets')}</MenuItem>}
          {actions.copyPanel && <MenuItem className={ROW} onSelect={actions.copyPanel} testId="panel-menu-copy-panel">{t('dashboards.panel.copyPanel')}</MenuItem>}
          {actions.newLibraryPanel && <MenuItem className={ROW} onSelect={actions.newLibraryPanel} testId="panel-menu-new-library">{t('dashboards.panel.newLibraryPanel')}</MenuItem>}
          {actions.ruleDraft && <RuleDraftMenuItem cluster={actions.ruleDraft.cluster} className={ROW} onOpen={actions.ruleDraft.open} />}
          {actions.picture && (
            <>
              <MenuItem className={ROW} onSelect={() => actions.picture?.('png')} testId="panel-menu-png">{t('dashboards.panel.picturePng')}</MenuItem>
              <MenuItem className={ROW} onSelect={() => actions.picture?.('pdf')} testId="panel-menu-pdf">{t('dashboards.panel.picturePdf')}</MenuItem>
            </>
          )}
          {actions.copyLink && <MenuItem className={ROW} onSelect={actions.copyLink} testId="panel-menu-link">{t('dashboards.panel.copyLink')}</MenuItem>}
          {onCsv && <MenuItem className={ROW} onSelect={onCsv} testId="panel-menu-csv">{t('dashboards.panel.csv')}</MenuItem>}
          {(actions.analysis?.compare || actions.analysis?.bands || actions.analysis?.trend || actions.analysis?.health) && (
            <div role="group" aria-label={t('dashboards.analysis.group')} data-testid="panel-menu-analysis">
              <MenuDivider />
              <MenuLabel>{t('dashboards.analysis.group')}</MenuLabel>
              {actions.analysis.compare && <MenuItem className={ROW} onSelect={actions.analysis.compare} testId="panel-menu-compare">{t('dashboards.analysis.compare')}</MenuItem>}
              {actions.analysis.bands && <MenuItem className={ROW} pressed={actions.analysis.bands.on} onSelect={actions.analysis.bands.toggle} testId="panel-menu-bands">{actions.analysis.bands.on ? t('dashboards.analysis.bandsOff') : t('dashboards.analysis.bandsOn')}</MenuItem>}
              {actions.analysis.health && <MenuItem className={ROW} pressed={actions.analysis.health.on} onSelect={actions.analysis.health.toggle} testId="panel-menu-health">{actions.analysis.health.on ? t('dashboards.analysis.health.hide') : t('dashboards.analysis.health.show')}</MenuItem>}
              {actions.analysis.trend && <MenuItem className={ROW} onSelect={actions.analysis.trend} testId="panel-menu-trend">{t('dashboards.analysis.trend')}</MenuItem>}
              {actions.analysis.versus && <MenuItem className={ROW} onSelect={actions.analysis.versus} testId="panel-menu-versus">{t('dashboards.analysis.versus')}</MenuItem>}
            </div>
          )}
          {(actions.quickEdit || actions.quickEditBlocked) && (
            <div role="group" aria-label={t('dashboards.quick.edit.group')} data-testid="panel-menu-quick-edit-group">
              <MenuDivider />
              <MenuLabel>{t('dashboards.quick.edit.group')}</MenuLabel>
              {actions.quickEdit && <MenuItem className={ROW} onSelect={actions.quickEdit} testId="panel-menu-quick-edit">{t('dashboards.quick.edit.item')}</MenuItem>}
              {!actions.quickEdit && actions.quickEditBlocked && (
                <MenuItem disabled reason={actions.quickEditBlocked} className={ROW} testId="panel-menu-quick-edit-blocked">{t('dashboards.quick.edit.item')}</MenuItem>
              )}
            </div>
          )}
          {(actions.quick || actions.adhoc) && (
            <div role="group" aria-label={t('dashboards.quick.group')} data-testid="panel-menu-quick">
              <MenuDivider />
              <MenuLabel>{t('dashboards.quick.group')}</MenuLabel>
              {actions.quick && QUICK_KEYS.map((k) => {
                const on = actions.quick?.value(k) ?? false
                return <MenuItem key={k} className={ROW} onSelect={() => actions.quick?.toggle(k)} testId={`panel-menu-quick-${k}`}>{t(`dashboards.quick.${k}.${on ? 'hide' : 'show'}`)}</MenuItem>
              })}
              {actions.adhoc && <MenuItem className={ROW} onSelect={actions.adhoc.toggle} testId="panel-menu-adhoc">{actions.adhoc.off ? t('dashboards.quick.adhocOn') : t('dashboards.quick.adhocOff')}</MenuItem>}
            </div>
          )}
          {actions.explain && <MenuItem className={ROW} onSelect={actions.explain} testId="panel-menu-explain">{t('dashboards.ai.explain')}</MenuItem>}
          {actions.ask && <MenuItem className={ROW} onSelect={actions.ask} testId="panel-menu-ask">{t('dashboards.panel.askAI')}</MenuItem>}
        </Menu>
      )}
    </div>
  )
}
