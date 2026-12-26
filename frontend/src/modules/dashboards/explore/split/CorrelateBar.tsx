import { useMemo, useState } from 'react'
import type { LogNames } from '@/utils/logNames'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { ListItem } from '@/components/ui/ListItem'
import { useObsSources } from '@/hooks/useObsSources'
import '../../strings'
import type { PanelResult } from '../../panels/common'
import type { QueryStore } from '../completion'
import { correlationsFor, fieldsOf, type Correlation, type Field } from '../correlate'

interface Props {
  result: PanelResult | null
  store: QueryStore
  offered: QueryStore[]
  // the label names of the cluster's log store (logNames.ts)
  names?: LogNames
  // opens the correlation in the second pane
  onPick: (c: Correlation) => void
}

const STORE_NAME: Record<QueryStore, string> = {
  prometheus: 'dashboards.explore.storePrometheus',
  loki: 'dashboards.explore.storeLoki',
  victorialogs: 'dashboards.explore.storeVictoriaLogs',
  tempo: 'dashboards.explore.storeTempo',
}

// The fields of the answer on screen as buttons: a press on one lists the other stores' queries that read it, and a
// press on a query opens it in the second pane. Nothing is read until that last press. A field no other store reads
// (no store offered for it) has no button.
export default function CorrelateBar({ result, store, offered, names, onPick }: Props) {
  const { t } = useTranslation()
  // the console cluster's features, which the page already holds; no Prometheus status is asked for
  const { namespaceAttribute: traceNamespace, stores } = useObsSources(undefined, { metrics: false }).traces
  const jaeger = !!stores?.includes('jaeger')
  const fields = useMemo(() => fieldsOf(result).map((f) => ({ f, c: correlationsFor(f, store, offered, names, traceNamespace, jaeger) })).filter((x) => x.c.length > 0), [result, store, offered, names, traceNamespace, jaeger])
  const [open, setOpen] = useState<Field | null>(null)
  if (fields.length === 0) return null
  const choices = open ? fields.find((x) => x.f.name === open.name && x.f.value === open.value)?.c ?? [] : []
  return (
    <div className="flex flex-col gap-1" data-testid="explore-correlate">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('dashboards.explore.correlate.label')}>
        <span className="text-xs text-fg-neutral-muted">{t('dashboards.explore.correlate.label')}</span>
        {fields.map(({ f }) => {
          const on = open?.name === f.name && open.value === f.value
          return (
            <ActionButton key={`${f.name}=${f.value}`} size="xsmall" aria-expanded={on} onClick={() => setOpen(on ? null : f)} data-testid="explore-correlate-field">
              {f.name}={f.value}
            </ActionButton>
          )
        })}
      </div>
      {choices.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label={t('dashboards.explore.correlate.choices')} data-testid="explore-correlate-choices">
          {choices.map((c) => (
            <li key={`${c.store}:${c.expr}`}>
              <ListItem onPress={() => { onPick(c); setOpen(null) }} disabled={!!c.why} detail={c.why ? t(`dashboards.valueMenu.navWhy.${c.why}`) : undefined} data-testid="explore-correlate-pick">
                <span className="text-xs text-fg-neutral-muted">{t(STORE_NAME[c.store])}</span> <code className="break-all text-xs">{c.expr}</code>
              </ListItem>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
