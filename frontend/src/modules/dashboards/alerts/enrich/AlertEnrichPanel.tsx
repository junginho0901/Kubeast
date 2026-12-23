import { useState } from 'react'

import type { AlertPanelProps } from '@/modules/contract'
import { enrichKindOf, enrichTarget } from './kinds'
import EnrichView from './EnrichView'
import { useEnrichReads } from './useEnrich'
import { usePublishedZone } from '../../zoneTime'

// The alert window's context panel (the alert-window slot of the dashboards module): for the alerts it knows it makes
// the reads of useEnrichReads while the window is open and hands what they gave to EnrichView, which draws it.
export default function AlertEnrichPanel({ alert }: AlertPanelProps) {
  const kind = enrichKindOf(alert.alertname)
  const target = kind ? enrichTarget(kind, alert.labels) : null
  const [logContainer, setLogContainer] = useState('')
  const reads = useEnrichReads(kind ?? 'crashLoop', kind ? target : null, logContainer, alert.cluster)
  // its times are written again when a page just left lets go of its zone
  usePublishedZone()
  if (!kind) return null
  return <EnrichView alert={alert} kind={kind} target={target} reads={reads} onChooseContainer={setLogContainer} />
}
