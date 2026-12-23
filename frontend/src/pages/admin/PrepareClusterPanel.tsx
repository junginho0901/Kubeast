import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, Copy, Download, Loader2 } from 'lucide-react'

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
    <button type="button" data-testid={testId} className="btn-row shrink-0" onClick={async () => setState((await copyText(text)) ? 'copied' : 'failed')}>
      {state === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {state === 'copied' ? t('cluster.check.copied', { defaultValue: 'Copied' }) : state === 'failed' ? t('cluster.check.copyFailed', { defaultValue: 'Not copied' }) : t('cluster.check.copy', { defaultValue: 'Copy' })}
    </button>
  )
}

export function CommandBox({ text, testId }: { text: string; testId: string }) {
  return (
    <div className="mt-1 flex items-start gap-2 rounded-lg border border-hairline bg-slate-900 px-3 py-2">
      <pre data-testid={testId} className="min-w-0 flex-1 overflow-x-auto whitespace-pre font-mono text-xs text-slate-200">{text}</pre>
      <CopyButton text={text} testId={`${testId}-copy`} />
    </div>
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

  if (isLoading) return <Loader2 className="h-4 w-4 animate-spin" aria-label={tr('cluster.register.prepare.loading', 'Loading')} />
  if (error) {
    return <p data-testid={`${idPrefix}-failed`} className="text-xs text-red-400 break-words">{failureText(error)}</p>
  }
  const view = panelView(data)
  if (view.kind === 'unavailable') {
    return <p data-testid={`${idPrefix}-unavailable`} className="text-xs text-slate-400 break-words">{view.reason}</p>
  }
  const shown = tabView(view, tab, context)
  const entry = eksAccessEntryCommand(eks)
  const tabClass = (active: boolean) =>
    `px-3 py-1.5 text-xs font-medium border-b-2 ${active ? 'border-primary-500 text-ink' : 'border-transparent text-slate-400 hover:text-slate-200'}`

  return (
    <div data-testid={`${idPrefix}-panel`}>
      <div className="flex gap-2 border-b border-slate-700">
        <button type="button" data-testid={`${idPrefix}-tab-rbac`} className={tabClass(tab === 'rbac')} onClick={() => setTab('rbac')}>
          {tr('cluster.register.prepare.rbac', 'RBAC')}
        </button>
        <button type="button" data-testid={`${idPrefix}-tab-credential`} className={tabClass(tab === 'credential')} onClick={() => setTab('credential')}>
          {tr('cluster.register.prepare.credential', 'Credential')}
        </button>
      </div>
      <label className="mt-3 block text-xs font-semibold text-slate-400">{tr('cluster.register.prepare.context', 'kubeconfig context of the cluster')}</label>
      <input
        data-testid={`${idPrefix}-context`}
        value={context}
        onChange={(e) => setContext(e.target.value)}
        placeholder="my-cluster"
        className="mt-1 w-full rounded-lg bg-slate-900 border border-control px-3 py-2 text-sm text-ink focus:outline-hidden focus:ring-2 focus:ring-primary-500"
      />
      <div className="mt-3 flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-slate-400">{shown.file}</p>
        <div className="flex gap-2">
          <CopyButton text={shown.text} testId={`${idPrefix}-text-copy`} />
          <button type="button" data-testid={`${idPrefix}-download`} className="btn-row shrink-0" onClick={() => download(shown.file, shown.text)}>
            <Download className="h-3.5 w-3.5" />
            {tr('cluster.register.prepare.download', 'Download')}
          </button>
        </div>
      </div>
      <pre data-testid={`${idPrefix}-text`} className="mt-1 max-h-48 overflow-auto rounded-lg border border-hairline bg-slate-900 px-3 py-2 font-mono text-xs text-slate-200 whitespace-pre">{shown.text}</pre>
      <p className="mt-3 text-xs font-semibold text-slate-400">{tr('cluster.register.prepare.apply', 'Then run')}</p>
      {shown.commands.map((c, i) => <CommandBox key={i} text={c} testId={`${idPrefix}-command-${tab}-${i}`} />)}
      {tab === 'credential' && (
        <p className="mt-1 text-[11px] text-slate-500">
          {tr('cluster.register.prepare.credentialHint', 'The last command writes kubeast-kubeconfig.yaml; paste it into the kubeconfig box. It holds a token that does not expire: keep the file private.')}
        </p>
      )}
      {entry && (
        <>
          <p className="mt-3 text-xs font-semibold text-slate-400">{tr('cluster.register.prepare.eks', 'EKS: the access entry for the role this kubeconfig uses, to run with the RBAC')}</p>
          <CommandBox text={entry} testId={`${idPrefix}-eks-entry`} />
        </>
      )}
      {view.chartVersion && <p className="mt-2 text-[11px] text-slate-500">{tr('cluster.register.prepare.version', 'Rendered by chart')} {view.chartVersion}</p>}
    </div>
  )
}
