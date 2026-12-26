import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { AlertPanelProps } from '@/modules/contract'
import { useCluster } from '@/contexts/ClusterContext'
import { usePermission } from '@/hooks/usePermission'
import { useAIState } from '@/hooks/usePrometheusQuery'
import { client } from '@/services/api/client'
import { failureText } from '@/utils/failureText'
import { alertSubject } from '@/utils/scrapeLabels'
import { uiLang } from '@/utils/uiLang'
import '../../strings'
import { answerOf } from './answer'
import GuidedFirst from './GuidedFirst'
import GuidedView from './GuidedView'
import { guidedShown, stepWindow, visibleSteps, workloadOf, type Playbook } from './playbooks'
import { routeAnswerOf } from './routeCheck'
import { emptyRun, press, type Run } from './run'

// The guided checks in the alert window (the alert-window slot of the dashboards module): off with AI, and for an alert
// that names no namespace and workload (their names are what the server's queries carry). It reads nothing when it
// opens or when a symptom is chosen: a press does one step.
export default function GuidedChecks({ alert }: AlertPanelProps) {
  const { currentCluster } = useCluster()
  const { has } = usePermission()
  const ai = useAIState()
  const { t } = useTranslation()
  const [playbook, setPlaybook] = useState<Playbook | null>(null)
  const [runs, setRuns] = useState<Partial<Record<Playbook, Run>>>({})
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const running = useRef(false)

  const namespace = alertSubject(alert.labels).labels.namespace ?? ''
  const workload = workloadOf(alert.labels)
  if (!workload || !guidedShown({ ai, cluster: currentCluster ?? '', alertCluster: alert.cluster, namespace, workload, has })) return null

  const steps = playbook ? visibleSteps(playbook, has) : []
  const run = (playbook && runs[playbook]) || emptyRun

  const onPress = async (id: string) => {
    if (!playbook || running.current) return
    running.current = true
    setBusy(true)
    setFailure('')
    const window = stepWindow(alert.starts_at, alert.resolved_at, Date.now())
    const body = (step: string) => ({ playbook, step, namespace, workload, window, lang: uiLang() })
    const result = await press(steps, run, id, async (step) => {
      // the route step is one read of the namespace's objects as the person: no query, no model
      if (step.source === 'k8s') {
        const { data } = await client.get(`/cluster/namespaces/${encodeURIComponent(namespace)}/route-check`, { params: { workload }, timeout: 30_000, listStatus: false })
        return routeAnswerOf(data)
      }
      const { data } = await client.post('/ai/guided-step', body(step.id), { headers: { 'X-Cluster-Name': currentCluster }, timeout: 90_000 })
      return answerOf(data)
    })
    setRuns((all) => ({ ...all, [playbook]: result.run }))
    if (result.error) setFailure(failureText(result.error) || t('dashboards.guided.failed'))
    setBusy(false)
    running.current = false
  }

  return (
    <GuidedView
      playbook={playbook} steps={steps} run={run} busy={busy} failure={failure}
      first={playbook && <GuidedFirst playbook={playbook} alertname={alert.alertname} labels={alert.labels} />}
      onPlaybook={(p) => { setPlaybook(p); setFailure('') }}
      onPress={onPress}
    />
  )
}
