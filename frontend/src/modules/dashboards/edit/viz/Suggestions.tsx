import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import type { Panel } from '../../model'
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

function Suggested({ panel, result, fromMs, toMs, kind, onPick, instant, sources }: Props) {
  const { t } = useTranslation()
  const list = useMemo(() => suggestionsFor(result, { instant }).filter((s) => !sources || s.kind === kind || kindThere(sources, s.kind)), [result, instant, sources, kind])
  if (!result) return <p className="text-xs text-slate-400" data-testid="suggest-empty">{t('dashboards.edit.wb.suggestWaiting')}</p>
  if (list.length === 0) return <p className="text-xs text-slate-400" data-testid="suggest-empty">{t('dashboards.edit.wb.suggestNone')}</p>
  return (
    <ul className="grid grid-cols-2 gap-2 xl:grid-cols-3" data-testid="suggestions">
      {list.slice(0, 6).map((s, i) => {
        const Body = PANEL_BODIES[s.kind]
        return (
          // the small picture sits beside the button, not in it: it is inert (no Tab stop, no press, not read out) and
          // the button's own box is stretched over the whole card, so a press anywhere on the card picks the kind
          <li
            key={s.kind}
            className={`relative flex h-full flex-col gap-1.5 rounded-xl border border-hairline bg-slate-800 p-2 hover:bg-slate-700 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary-400 ${kind === s.kind ? 'ring-2 ring-inset ring-primary-400' : ''}`}
          >
            <div inert className="pointer-events-none block h-20 overflow-hidden" data-testid={`suggest-${s.kind}-picture`}>
              {Body && <Body panel={{ ...panel, kind: s.kind }} title="" result={result} fromMs={fromMs} toMs={toMs} />}
            </div>
            <button
              type="button"
              aria-pressed={kind === s.kind}
              onClick={() => onPick(s.kind)}
              className="flex flex-col gap-1.5 text-left outline-none after:absolute after:inset-0 after:rounded-xl after:content-['']"
              data-testid={`suggest-${s.kind}`}
            >
              <span className="text-xs font-medium text-ink">{t(`dashboards.edit.wb.kind.${s.kind}`)}{i === 0 ? ` · ${t('dashboards.edit.wb.best')}` : ''}</span>
              <span className="text-xs text-slate-400">{t(`dashboards.suggest.reason.${s.reason}`)}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
