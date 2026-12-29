import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import type { Notice } from './postAssist'

// What the code saw of an AI help answer, one sentence each, with the button that acts on it. The ids are the server's
// (`notices` of the answer) and the screen's own (lookFor.ts, levelFit.ts); an id this screen has no words for is not drawn.

const KNOWN = new Set([
  'cut', 'other_namespace', 'cluster_name', 'no_metrics_query', 'list_cut', 'list_part', 'list_unread',
  'names_found', 'names_found_more', 'names_none', 'names_unread', 'no_store', 'own_namespaces',
  'no_lines', 'text_search', 'level_unchecked', 'level_not_swapped', 'words_search', 'nothing_changed', 'part_dropped', 'thresholds_far', 'nothing_done',
])

export type NoticeAction = 'useNames' | 'askNames' | 'undoText' | 'byLevel' | 'byText' | 'chooseNamespace' | 'openCluster' | 'asFractions'

export interface ShownNotice extends Notice {
  action?: { id: NoticeAction; run: () => void; disabled?: boolean }
}

// the region is always there, so what appears in it is read out
export function Notices({ items }: { items: readonly ShownNotice[] }) {
  const { t } = useTranslation()
  const shown = items.filter((n) => KNOWN.has(n.id))
  return (
    <div role="status" className={shown.length > 0 ? 'flex flex-col gap-1' : 'sr-only'} data-testid="ai-notices">
      {shown.map((n, i) => (
        <div key={`${n.id}-${i}`} className="flex flex-wrap items-center gap-2" data-testid={`ai-notice-${n.id}`}>
          <p className="text-xs text-fg-neutral-muted [overflow-wrap:anywhere]">
            {t(`dashboards.aiFacts.notice.${n.id}`, Object.fromEntries(Object.entries(n.args ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v])))}
          </p>
          {n.action && (
            <ActionButton size="xsmall" disabled={n.action.disabled} onClick={n.action.run} data-testid={`ai-notice-action-${n.action.id}`}>
              {t(`dashboards.aiFacts.action.${n.action.id}`)}
            </ActionButton>
          )}
        </div>
      ))}
    </div>
  )
}
