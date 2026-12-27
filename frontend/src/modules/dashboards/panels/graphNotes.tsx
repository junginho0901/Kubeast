import { useTranslation } from 'react-i18next'

import type { CallsAnswer } from './consoleReads'
import { connectionsUnread, dropsUnread, mergedByName, unreadSources } from './nodeGraph'
import { SelfNote } from './selfRead'
import { StoreWarnings } from '@/components/StoreWarnings'

/** A line for each source of the calls that was not read, with why, and one when same-named services are counted together. */
export function SourceNotes({ calls }: { calls: CallsAnswer }) {
  const { t } = useTranslation()
  return (
    <>
      {unreadSources(calls).map((s) => <p key={s.source} className="text-xs text-fg-neutral-muted" data-testid="nodegraph-source-note">{t(`dashboards.lists.graph.source.${s.reason}`, { source: s.source, defaultValue: t('dashboards.lists.graph.source.failed', { source: s.source }) })}</p>)}
      {connectionsUnread(calls) && <p className="text-xs text-fg-neutral-muted" data-testid="nodegraph-connections-note">{t('dashboards.lists.graph.connectionsUnread')}</p>}
      {dropsUnread(calls) && <p className="text-xs text-fg-neutral-muted" data-testid="nodegraph-drops-note">{t('dashboards.lists.graph.dropsUnread')}</p>}
      <StoreWarnings warnings={calls.warnings} />
      {mergedByName(calls) && <p className="text-xs text-fg-neutral-muted" data-testid="nodegraph-merged-note">{t('dashboards.lists.graph.mergedByName')}</p>}
    </>
  )
}

/** That the drawing is not all the calls: how many of how many, or that the answer was cut with no count of what is beyond. */
export function CutNote({ shown, total, more, testId }: { shown: number; total: number; more: boolean; testId: string }) {
  const { t } = useTranslation()
  return <p className="text-xs text-fg-neutral-muted" data-testid={testId}>{more ? t('dashboards.lists.graph.more', { shown, total }) : t('dashboards.lists.graph.moreUnknown', { shown })}</p>
}

/** Why no call is drawn: "no calls" only when every source was read, else that they were not read or not all of them. */
const noCallsKey = (calls: CallsAnswer): string =>
  unreadSources(calls).length === 0 ? connectionsUnread(calls) ? 'dashboards.lists.graph.noneNoConnections' : 'dashboards.lists.graph.none' : calls.sources.some((s) => s.read) ? 'dashboards.lists.graph.noneRead' : 'dashboards.lists.graph.nothingRead'

/** The place of the drawing when no call is drawn, with the sources that were not read under it. */
export function NoCalls({ calls, text, testId }: { calls: CallsAnswer; text?: string; testId: string }) {
  const { t } = useTranslation()
  return <SelfNote tone="quiet" text={text || t(noCallsKey(calls))} testId={testId}><SourceNotes calls={calls} /></SelfNote>
}
