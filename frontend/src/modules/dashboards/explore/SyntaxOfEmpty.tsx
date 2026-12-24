import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { PanelResult } from '../panels/common'
import type { QueryStore } from './completion'
import { problemsOfRun, type QueryProblem } from './queryCheck'
import { resultIsEmpty } from './resultEmpty'

/**
 * Under a result of 0 rows: when the query that ran does not parse, say where. It reads the text already on the page
 * (the parser is in the browser), so no query is sent. Nothing shows for a valid query or a result with rows.
 */
export default function SyntaxOfEmpty({ store, expr, result }: { store: QueryStore; expr: string; result: PanelResult | null | undefined }) {
  const { t } = useTranslation()
  const empty = resultIsEmpty(result)
  const [found, setFound] = useState<{ expr: string; problem: QueryProblem } | null>(null)
  useEffect(() => {
    if (!empty) return
    let live = true
    void problemsOfRun(store, expr).then((p) => { if (live) setFound(p.length > 0 ? { expr, problem: p[0] } : null) })
    return () => { live = false }
  }, [empty, store, expr])
  if (!empty || !found || found.expr !== expr) return null
  return (
    <p className="text-xs text-fg-neutral-muted" role="status" data-testid="explore-empty-syntax">
      {t('dashboards.explore.check.emptyLead')} {t(`dashboards.explore.check.${found.problem.key}`, found.problem.params)}
    </p>
  )
}
