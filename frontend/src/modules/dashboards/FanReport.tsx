import { useEffect } from 'react'

import { seriesKey } from './fanOut'
import type { PanelResult } from './panels/common'

/**
 * Tells the enlarged window the answer as the panel draws it (after its transformations and the top-series cut), whenever
 * the series or the labels of it change, so the fan-out's cells are made from what the cells then filter. Draws nothing.
 */
export default function FanReport({ result, onResult }: { result: PanelResult; onResult: (result: PanelResult) => void }) {
  const signature = result.frames.map(seriesKey).join('\n')
  useEffect(() => {
    onResult(result)
    // the cells need the series and labels, so a new answer with the same ones is no news
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onResult, signature])
  return null
}
