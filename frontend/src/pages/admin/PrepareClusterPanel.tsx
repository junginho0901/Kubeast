import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, Copy, Download } from '@/components/ui/icons'

import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Field } from '@/components/ui/Field'
import { ProgressCircle } from '@/components/ui/ProgressCircle'
import { ResultSection } from '@/components/ui/ResultSection'
import { Tabs } from '@/components/ui/Tabs'
import { TextField } from '@/components/ui/TextField'
import { clustersApi, type ConnectionResult } from '@/services/api/clusters'
import { copyText } from '@/utils/clipboard'
import { failureText } from '@/utils/failureText'
import { eksAccessEntryCommand, panelView, tabView, type PanelTab } from './rbacPanel'

// The RBAC a cluster needs before Kubeast can be registered on it, as the chart rendered it: the two files with Copy and
// Download, and the commands that apply them. Used by Register cluster ("Prepare the cluster") and by Edit cluster
// ("RBAC for this cluster"). It reads one install text from auth-service and asks nothing of any cluster.

function download(file: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/yaml' }))
  const a = document.createElement('a')
  a.href = url
  a.download = file
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

function CopyButton({ text, testId }: { text: string; testId: string }) {
  const { t } = useTranslation()
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <ActionButton size="xsmall" data-testid={testId} className="shrink-0" onClick={async () => setState((await copyText(text)) ? 'copied' : 'failed')}>
      {state === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {state === 'copied' ? t('cluster.check.copied', { defaultValue: 'Copied' }) : state === 'failed' ? t('cluster.check.copyFailed', { defaultValue: 'Not copied' }) : t('cluster.check.copy', { defaultValue: 'Copy' })}
    </ActionButton>
  )
}

export function CommandBox({ text, testId }: { text: string; testId: string }) {
  return (
    <Callout className="mt-1" action={<CopyButton text={text} testId={`${testId}-copy`} />}>
      <pre data-testid={testId} className="min-w-0 overflow-x-auto whitespace-pre font-mono text-xs text-fg-neutral">{text}</pre>
    </Callout>
  )
}

interface Props {
  // the Test result of the kubeconfig being registered: its EKS cluster and role, when it names them
  eks?: Pick<ConnectionResult, 'eks_cluster' | 'eks_role_arn'> | null
  idPrefix: string
}

export default function PrepareClusterPanel({ eks, idPrefix }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const [tab, setTab] = useState<PanelTab>('rbac')
  const [context, setContext] = useState('')
  const { data, isLoading, error } = useQuery({
    queryKey: ['target-rbac'],
    queryFn: () => clustersApi.targetRbac(),
    staleTime: 5 * 60_000,
    retry: false,
  })

  if (isLoading) return <ProgressCircle aria-label={tr('cluster.register.prepare.loading', 'Loading')} />
  if (error) {
    return <ResultSection size="small" tone="critical" data-testid={`${idPrefix}-failed`} title={failureText(error)} />
  }
  const view = panelView(data)
  if (view.kind === 'unavailable') {
    return <ResultSection size="small" data-testid={`${idPrefix}-unavailable`} title={view.reason} />
  }
  const shown = tabView(view, tab, context)
  const entry = eksAccessEntryCommand(eks)

  return (
    <div data-testid={`${idPrefix}-panel`}>
      <Tabs
        aria-label={tr('cluster.register.prepare.title', 'Prepare the cluster')}
        semantics="pressed"
        value={tab}
        onValueChange={setTab}
        tabs={[
          { value: 'rbac', testId: `${idPrefix}-tab-rbac`, label: tr('cluster.register.prepare.rbac', 'RBAC') },
          { value: 'credential', testId: `${idPrefix}-tab-credential`, label: tr('cluster.register.prepare.credential', 'Credential') },
        ]}
      />
      <Field className="mt-3" label={tr('cluster.register.prepare.context', 'kubeconfig context of the cluster')}>
        {(ids) => (
          <TextField
            {...ids}
            data-testid={`${idPrefix}-context`}
            value={context}
            onChange={(e) => setContext(e.target.value)}
            placeholder="my-cluster"
            className="w-full"
          />
        )}
      </Field>
      <div className="mt-3 flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-fg-neutral-muted">{shown.file}</p>
        <div className="flex gap-2">
          <CopyButton text={shown.text} testId={`${idPrefix}-text-copy`} />
          <ActionButton size="xsmall" data-testid={`${idPrefix}-download`} className="shrink-0" onClick={() => download(shown.file, shown.text)}>
            <Download className="h-3.5 w-3.5" />
            {tr('cluster.register.prepare.download', 'Download')}
          </ActionButton>
        </div>
      </div>
      <Callout className="mt-1">
        <pre data-testid={`${idPrefix}-text`} className="max-h-48 overflow-auto font-mono text-xs text-fg-neutral whitespace-pre">{shown.text}</pre>
      </Callout>
      <p className="mt-3 text-xs font-semibold text-fg-neutral-muted">{tr('cluster.register.prepare.apply', 'Then run')}</p>
      {shown.commands.map((c, i) => <CommandBox key={i} text={c} testId={`${idPrefix}-command-${tab}-${i}`} />)}
      {tab === 'credential' && (
        <p className="mt-1 text-t1 text-fg-neutral-subtle">
          {tr('cluster.register.prepare.credentialHint', 'The last command writes kubeast-kubeconfig.yaml; paste it into the kubeconfig box. It holds a token that does not expire: keep the file private.')}
        </p>
      )}
      {entry && (
        <>
          <p className="mt-3 text-xs font-semibold text-fg-neutral-muted">{tr('cluster.register.prepare.eks', 'EKS: the access entry for the role this kubeconfig uses, to run with the RBAC.')}</p>
          <CommandBox text={entry} testId={`${idPrefix}-eks-entry`} />
        </>
      )}
      {view.chartVersion && <p className="mt-2 text-t1 text-fg-neutral-subtle">{tr('cluster.register.prepare.version', 'Rendered by chart')} {view.chartVersion}</p>}
    </div>
  )
}
