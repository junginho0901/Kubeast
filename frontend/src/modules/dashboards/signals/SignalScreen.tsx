import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'

import { ResultSection } from '@/components/ui/ResultSection'
import { useAIContext } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'
import { useObsSources } from '@/hooks/useObsSources'
import { OBS_READ_PERMISSION } from '@/utils/obsSources'
import '../strings'
import Drilldown from '../drilldown/Drilldown'
import ProfilesView from '../profiles/ProfilesView'
import { signalOn, type Screen } from './signalOn'
import { TRACE_TABS } from './traceTabs'

const Explore = lazy(() => import('../explore/ExplorePage'))

// One signal's screen. It reads the cluster's sources once (the answers the console already holds); while they are not
// in nothing is drawn, and with no source, or no right to read it, an address opened by hand gets one grey line.
// The query screens are the Explore page held to the signal's store, so their reads, limits and AI context are Explore's;
// Profiles is its own screen (profiles/ProfilesView): it reads nothing until a run.
export default function SignalScreen({ screen }: { screen: Screen }) {
  const sources = useObsSources(undefined, { metrics: screen === 'metrics' })
  const state = screen === 'profiles' ? sources.profiles.state : screen === 'metrics' ? sources.metrics.state : screen === 'logs' ? sources.logs.state : sources.traces.state
  // the list of clusters with such a store was not read: said, or the screen would stay empty
  if (screen !== 'metrics' && state === 'unknown' && sources[screen].unread) return <StoresUnread screen={screen} />
  // a source answer that has not come in draws nothing; one that failed says so, as the floating chat is told
  if (state === 'unknown') return sources.readError !== undefined ? <SourcesFailed screen={screen} error={sources.readError} /> : null
  if (!signalOn(sources, screen)) {
    // the cluster has the store and the person may not read it: not the same as having none
    const denied = screen !== 'metrics' && sources[screen].state === 'on' && !sources[screen].readable
    return denied ? <NoPermission screen={screen} /> : <NoSource screen={screen} />
  }
  if (screen === 'profiles') return <ProfilesView />
  return (
    <Suspense fallback={null}>
      <Explore
        signal={screen}
        presets={screen === 'traces' && sources.traces.metricsQuery ? TRACE_TABS : undefined}
        drilldown={(screen !== 'traces' || sources.traces.metricsQuery) ? <Drilldown screen={screen} /> : undefined}
      />
    </Suspense>
  )
}

// The one grey line of a signal screen opened by address with no source (or no right) behind it; the floating chat is told the same.
function NoSource({ screen }: { screen: Screen }) {
  const { t } = useTranslation()
  useAIContext({ source: 'base', summary: `${screen} · nothing to read on this cluster`, data: { screen, state: 'no_source' } }, [screen])
  return (
    <div className="mx-auto max-w-[1800px]">
      <ResultSection size="small" title={t(`dashboards.signal.${screen}Off`)} data-testid="signal-off" />
    </div>
  )
}

// The same place for a person who may not read the signal (its store is there); the floating chat is told the same.
function NoPermission({ screen }: { screen: Exclude<Screen, 'metrics'> }) {
  const { t } = useTranslation()
  useAIContext({ source: 'base', summary: `${screen} · no permission to read on this cluster`, data: { screen, state: 'no_permission', permission: OBS_READ_PERMISSION } }, [screen])
  return (
    <div className="mx-auto max-w-[1800px]">
      <ResultSection size="small" title={t(`dashboards.signal.${screen}Denied`, { permission: OBS_READ_PERMISSION })} data-testid="signal-denied" />
    </div>
  )
}

// A signal screen of a cluster whose stores could not be listed: neither "no store" nor an empty page.
function StoresUnread({ screen }: { screen: Screen }) {
  const { t } = useTranslation()
  useAIContext({ source: 'base', summary: `${screen} · which stores this cluster has could not be read`, data: { screen, state: 'sources_failed' } }, [screen])
  return (
    <div className="mx-auto max-w-[1800px]">
      <ResultSection size="small" tone="critical" title={t('dashboards.signal.storesUnread')} data-testid="signal-stores-unread" />
    </div>
  )
}

// A signal screen whose source read failed: the screen would stay empty for good, so it says why (the chat is told the same).
function SourcesFailed({ screen, error }: { screen: Screen; error: unknown }) {
  const { t } = useTranslation()
  const reason = failureText(error)
  useAIContext({ source: 'base', summary: `${screen} · the cluster's sources could not be read: ${reason}`, data: { screen, state: 'sources_failed', ...failureFields('sources', error) } }, [screen, error, reason])
  return (
    <div className="mx-auto max-w-[1800px]">
      <ResultSection size="small" tone="critical" title={t('dashboards.signal.sourcesFailed', { reason })} data-testid="signal-sources-failed" />
    </div>
  )
}
