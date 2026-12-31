import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionCard } from '@/components/ui/ActionCard'

import type { Panel } from '../../model'
import { drawnPanel } from '../../drawnPanel'
import { PANEL_BODIES } from '../../panels/bodies'
import type { PanelResult } from '../../panels/common'
import { suggestionsFor } from './shape'
import KindGallery from './KindGallery'
import { galleryKinds } from './kindList'
import { kindThere } from '../panel/sourceChoices'
import type { ObsSources } from '@/utils/obsSources'

interface Props {
  panel: Panel
  result: PanelResult | null
  fromMs: number
  toMs: number
  kind: string
  // the person's pick (Apply of the suggestion): the kind changes, nothing is read
  onPick: (kind: string) => void
  instant?: boolean
  // the zone the dashboard writes its times in
  timezone?: string
  // the sources of the cluster: a kind that reads a store the cluster lacks is not suggested (the kind in use stays)
  sources?: ObsSources
}

// The kinds that suit the answer the preview has read, best first, each drawn small from that same answer: picking a
// kind is a look at the answer in another shape, never a query of its own.
export default function Suggestions(props: Props) {
  // the suggestions for the answer read, then the gallery of every kind (2-16): one screen, the same pick
  const kinds = useMemo(() => galleryKinds(props.sources, props.kind), [props.sources, props.kind])
  return (
    <div className="flex flex-col gap-4">
      <Suggested {...props} />
      <KindGallery kinds={kinds} kind={props.kind} onPick={props.onPick} />
    </div>
  )
}

function Suggested({ panel: written, result, fromMs, toMs, kind, onPick, instant, timezone, sources }: Props) {
  const { t } = useTranslation()
  const panel = useMemo(() => drawnPanel(written, timezone, Date.now(), result?.frames), [written, timezone, result])
  const list = useMemo(() => suggestionsFor(result, { instant }).filter((s) => !sources || s.kind === kind || kindThere(sources, s.kind)), [result, instant, sources, kind])
  if (!result) return <p className="text-xs text-fg-neutral-muted" data-testid="suggest-empty">{t('dashboards.edit.wb.suggestWaiting')}</p>
  if (list.length === 0) return <p className="text-xs text-fg-neutral-muted" data-testid="suggest-empty">{t('dashboards.edit.wb.suggestNone')}</p>
  return (
    <ul className="grid grid-cols-2 gap-2 lg:grid-cols-3" data-testid="suggestions">
      {list.slice(0, 6).map((s, i) => {
        const Body = PANEL_BODIES[s.kind]
        return (
          // the button is the whole card; the small picture lies over its top, beside it and not in it: it is inert (no Tab
          // stop, no press, not read out), so a press anywhere on the card picks the kind
          <li key={s.kind} className="relative">
            <ActionCard
              aria-pressed={kind === s.kind}
              onClick={() => onPick(s.kind)}
              className="flex h-full w-full flex-col justify-start gap-1.5 pt-[6.25rem]"
              data-testid={`suggest-${s.kind}`}
            >
              <span className="text-xs font-medium text-fg-neutral">{t(`dashboards.edit.wb.kind.${s.kind}`)}{i === 0 ? ` · ${t('dashboards.edit.wb.best')}` : ''}</span>
              <span className={`text-xs ${kind === s.kind ? 'text-fg-neutral' : 'text-fg-neutral-muted'}`}>{t(`dashboards.suggest.reason.${s.reason}`)}</span>
            </ActionCard>
            <div inert className="pointer-events-none absolute inset-x-3 top-3 block h-20 overflow-hidden [&_[role=status]]:hidden" data-testid={`suggest-${s.kind}-picture`}>
              {Body && <Body panel={{ ...panel, kind: s.kind, options: { ...panel.options, legend: { showLegend: false } } }} title="" result={result} fromMs={fromMs} toMs={toMs} />}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
