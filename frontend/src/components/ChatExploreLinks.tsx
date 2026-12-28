import { ExternalLink } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'

import { usePermission } from '@/hooks/usePermission'
import { useModulesOn } from '@/modules/useModulesOn'
import { PANEL_STORE, exploreLinksOf, exploreLinksShown, holdsMaskPlaceholder } from '@/utils/exploreLinks'

// a link of a query that holds a placeholder for a masked value is not drawn: it would open another query
const linksToDraw = (call: unknown) => exploreLinksOf(call).filter((l) => !holdsMaskPlaceholder(l.query))

// "Open in Explore" under an AI answer or beside an investigation's call: one link for each metric, log or trace read
// the call made, in a new window. Drawn only while the dashboards module is on and the person may open Explore (the
// server made the address and checked the same when the call ran; this checks again when the answer is shown).
function useShownLinks(calls: unknown[]) {
  const modules = useModulesOn()
  const { has, namespacesOn } = usePermission()
  return calls.map((call) => exploreLinksShown(linksToDraw(call), modules, has, namespacesOn))
}

function LinkList({ links, compact }: { links: ReturnType<typeof exploreLinksShown>; compact?: boolean }) {
  const { t } = useTranslation()
  return (
    <span className={compact ? 'inline-flex flex-wrap gap-2' : 'flex flex-wrap gap-3'} data-testid="explore-links">
      {links.map((l) => (
        <a
          key={l.path}
          href={l.path}
          target="_blank"
          rel="noopener noreferrer"
          title={l.store === PANEL_STORE ? l.title || l.query : l.query}
          className="inline-flex min-h-6 items-center gap-1 text-xs text-fg-brand underline"
          data-testid="explore-link"
          data-store={l.store}
        >
          <ExternalLink aria-hidden className="h-3 w-3" />
          {l.store === PANEL_STORE ? t('aiChat.openDashboardPanel', 'Open dashboard panel') : t('aiChat.openInExplore', 'Open in Explore')}
        </a>
      ))}
      {links.some((l) => l.more) && <span className="inline-flex min-h-6 items-center text-xs text-fg-neutral-muted">{t('aiChat.morePanels', 'More panels may read this metric')}</span>}
    </span>
  )
}

// A call that holds no link asks nothing: the module list, the grant and the strings are read only for one that does.
const hasLinks = (call: unknown): boolean => linksToDraw(call).length > 0

function CallLinks({ call, compact }: { call: unknown; compact?: boolean }) {
  const [links] = useShownLinks([call])
  return links.length === 0 ? null : <LinkList links={links} compact={compact} />
}

/** One call's links, beside it (an investigation's table). */
export function ExploreLinksOf({ call, compact = false }: { call: unknown; compact?: boolean }) {
  return hasLinks(call) ? <CallLinks call={call} compact={compact} /> : null
}

/** The links of every call of an answer, under it (AI Chat and the floating chat). */
export function ChatExploreLinks({ toolCalls }: { toolCalls?: unknown[] }) {
  const calls = (toolCalls ?? []).filter(hasLinks)
  if (calls.length === 0) return null
  return (
    <div className="mt-2 flex flex-col gap-1" data-testid="chat-explore-links">
      {calls.map((c, i) => <CallLinks key={i} call={c} />)}
    </div>
  )
}
