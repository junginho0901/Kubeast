import { useMemo } from 'react'

import type { LogSearchLine } from '@/services/api/types'
import type { LogLevel } from '../panels/logLines'
import { Facets } from './FacetBar'
import type { Facet, Pick } from './facets'
import { pinnedValues, samePin, type Pin } from './pins'
import { usePins } from './usePins'

/** The filter list with the log pins of the cluster. It is mounted when the list is opened, so the pins are read then and not before. */
export default function FacetsWithPins({ facets, picks, onPick, onClear, cluster, lines, levels }: {
  facets: Facet[]
  picks: Pick[]
  onPick: (p: Pick) => void
  onClear: () => void
  cluster: string | undefined
  lines: LogSearchLine[]
  levels: LogLevel[]
}) {
  const pins = usePins(cluster, true)
  const values = useMemo(() => pinnedValues(pins.sets, lines, levels), [pins.sets, lines, levels])
  const view = useMemo(() => ({
    values, labels: pins.labels, failure: pins.failure, loading: pins.loading, canWrite: pins.canWrite, onWrite: pins.write,
    isPinned: (pin: Pin) => [pins.sets.mine, ...pins.sets.shared].find((s) => s?.own && s.pins.some((p) => samePin(p, pin)))?.kind ?? null,
  }), [values, pins])
  return <Facets facets={facets} picks={picks} onPick={onPick} onClear={onClear} pins={view} />
}
