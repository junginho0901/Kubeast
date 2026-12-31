import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, Copy, KeySquare } from '@/components/ui/icons'

import { ActionFailure } from '@/components/ActionFailure'
import { copyText } from '@/utils/clipboard'
import { failureText } from '@/utils/failureText'
import { api } from '@/services/api'
import { clustersApi } from '@/services/api/clusters'
import type { CreatedAPIKey } from '@/services/api/api_keys'
import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dialog } from '@/components/ui/Dialog'
import { EditorFrame } from '@/components/ui/EditorFrame'
import { Field, Fieldset } from '@/components/ui/Field'
import { ResultSection } from '@/components/ui/ResultSection'
import { SectionHead } from '@/components/ui/SectionHead'
import Select from '@/components/ui/Select'
import { TagGroup } from '@/components/ui/TagGroup'
import { TextField } from '@/components/ui/TextField'
import { ValueChip } from '@/components/ui/ValueChip'
import { formatWhen } from '@/pages/admin/accessRequestFormat'
import { SnackbarNotice } from '@/components/ui/SnackbarNotice'
import { formatScope } from './apiKeyFormat'
import { useMCPConfig } from './accountReady'
import { Divider } from '@/components/ui/Divider'
import { IdentityConfirm } from '@/components/IdentityConfirm'
import { afterRefusal, keepForReauth, keepReauthReturn, takeKept, type RecentSignInRefusal } from '@/services/identityConfirm'
import { heldPerson } from '@/services/personStorage'
import { ReadFailed } from '@/components/ReadFailed'
import { LoadingSection } from '@/components/ui/LoadingSection'

// Settings → API keys: the signed-in user's keys for automation. A key is
// issued once (name, expiry, clusters, role ceiling), shown a single time,
// and revoked from the list. Shown only while the installation allows keys.

const CEILINGS = ['Read', 'Write', 'Admin']

export default function ApiKeysSection() {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, opts?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...opts })
  const queryClient = useQueryClient()

  const { data: config } = useQuery({ queryKey: ['api-keys', 'config'], queryFn: api.getAPIKeysConfig, staleTime: 60_000 })
  const { state: mcpState, query: mcpQuery } = useMCPConfig()
  const mcp = mcpQuery.data
  const enabled = !!config?.enabled
  const maxDays = config?.max_days ?? 90
  const { data: keys = [], error: keysError, isLoading: keysLoading, refetch: readKeysAgain } = useQuery({ queryKey: ['api-keys', 'mine'], queryFn: api.listMyAPIKeys, enabled })
  const { data: clusters = [], error: clustersError, refetch: readClustersAgain } = useQuery({
    queryKey: ['clusters-accessible'],
    queryFn: () => clustersApi.listClusters(true),
    staleTime: 30_000,
    enabled,
  })

  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  // the expiry as typed: a number kept as a number turns an emptied field into 0 and "-1" typed after it into "01"
  const [daysText, setDaysText] = useState('30')
  const days = /^\d+$/.test(daysText.trim()) ? Number(daysText.trim()) : NaN
  const [selected, setSelected] = useState<string[]>([])
  const [ceiling, setCeiling] = useState('Read')
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<CreatedAPIKey | null>(null)
  const [copied, setCopied] = useState(false)
  // the key is shown only this once: a refused copy says so and stays
  const [copyFailed, setCopyFailed] = useState(false)
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null)
  // the name of the key the last Revoke took away, said in the card until the next issue or revoke
  const [revokedName, setRevokedName] = useState<string | null>(null)
  // the key is shown only this once: the card may sit below the fold, so its box is brought into view
  const createdRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (created) createdRef.current?.scrollIntoView({ block: 'nearest' })
  }, [created])

  const [asking, setAsking] = useState<RecentSignInRefusal | null>(null)
  // back from the identity provider: the window opens again with what was chosen
  useEffect(() => {
    const kept = takeKept(heldPerson(), 'apiKey')
    if (!kept) return
    setName(String(kept.name ?? ''))
    setDaysText(String(kept.daysText ?? '30'))
    setSelected(Array.isArray(kept.selected) ? kept.selected.map(String) : [])
    setCeiling(CEILINGS.includes(String(kept.ceiling)) ? String(kept.ceiling) : 'Read')
    setOpen(true)
  }, [])

  const openModal = () => {
    setName('')
    setDaysText(String(Math.min(30, maxDays)))
    setSelected([])
    setCeiling('Read')
    setError(null)
    setOpen(true)
  }

  // the variable says whether this is the second send, after the person confirmed who they are
  const create = useMutation<CreatedAPIKey, unknown, boolean>({
    mutationFn: () =>
      api.createAPIKey({
        name: name.trim(),
        expires_in_days: days,
        cluster_ids: selected.length > 0 ? selected : undefined,
        role_ceiling: ceiling,
      }),
    onSuccess: (key) => {
      setOpen(false)
      setCreated(key)
      setCopied(false)
      setCopyFailed(false)
      setRevokedName(null)
      queryClient.invalidateQueries({ queryKey: ['api-keys', 'mine'] })
    },
    onError: (err: unknown, sentAgain) => {
      const refusal = afterRefusal(err, sentAgain)
      if (refusal) setAsking(refusal)
      else setError(`${tr('apiKeys.failed', 'The key was not created.')} ${failureText(err)}`)
    },
  })
  const revoke = useMutation({
    mutationFn: (id: string) => api.deleteAPIKey(id),
    onSuccess: (_, id) => {
      setConfirmRevoke(null)
      setRevokedName(keys.find((k) => k.id === id)?.name ?? id)
      // the key just issued and now revoked is no longer shown as one to copy
      if (created?.id === id) setCreated(null)
      queryClient.invalidateQueries({ queryKey: ['api-keys', 'mine'] })
    },
  })

  if (!enabled) return null

  // what the server refuses (CreateAPIKey), said under its field while Issue key waits
  const nameBlank = name !== '' && name.trim() === ''
  const daysOk = Number.isInteger(days) && days >= 1 && days <= maxDays

  const copy = async () => {
    if (!created) return
    const ok = await copyText(created.key)
    setCopied(ok)
    setCopyFailed(!ok)
  }
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  const allLabel = tr('apiKeys.allClusters', 'All clusters you can reach')

  return (
    <Card data-testid="account-api-keys">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div className="flex items-center gap-3">
          <Callout className="p-2">
            <KeySquare className="w-5 h-5 text-fg-neutral-muted" />
          </Callout>
          <SectionHead
            title={tr('apiKeys.title', 'API keys')}
            description={tr('apiKeys.subtitle', 'For scripts and CI. A key is exchanged for a short access token and never grants more than you hold.')}
          />
        </div>
        <ActionButton variant="brandSolid" data-testid="api-key-create-open" onClick={openModal} className="shrink-0">
          {tr('apiKeys.create', 'Create key')}
        </ActionButton>
      </div>

      {mcpState === 'off' && (
        <p className="mb-4 text-sm text-fg-neutral-muted" data-testid="api-key-mcp-ai-off">
          {tr('apiKeys.mcp.aiOff', 'Connecting an AI agent (MCP) needs AI, which is off on this installation (ai.enabled).')}
        </p>
      )}
      {mcpState === 'on' && mcpQuery.isError && !mcp && (
        <p className="mb-4 text-sm text-fg-neutral-muted" data-testid="api-key-mcp-failed">
          {tr('apiKeys.mcp.readFailed', 'Could not read whether AI agents (MCP) can connect: {{reason}}', { reason: failureText(mcpQuery.error) })}
        </p>
      )}
      {mcpState !== 'off' && mcp?.enabled && (
        <div className="mb-4" data-testid="api-key-mcp">
          <Divider className="mb-3" />
          <div className="text-sm font-semibold text-fg-neutral">{tr('apiKeys.mcp.title', 'Connect an AI agent (MCP)')}</div>
          <p className="mt-1 text-sm text-fg-neutral-muted">
            {tr('apiKeys.mcp.body', 'Agents such as Claude Code and Cursor connect with this API key instead of a kubeconfig. They get read-only tools within your permissions, and every call is audited.')}
            {mcp.write_tools && <span data-testid="api-key-mcp-write"> {tr('apiKeys.mcp.writeBody', 'A key with a Write ceiling also gets the write tools. There is no approval step: your own or a temporarily granted role (access request) applies. The guard refuses or flags Argo CD-managed objects.')}</span>}
          </p>
          <div className="mt-2 text-xs text-fg-neutral-subtle">{tr('apiKeys.mcp.command', 'Registration command (replace the key with the value shown when it was created)')}</div>
          <Callout className="mt-1 p-2">
            <pre className="overflow-x-auto font-mono text-xs">
              {`claude mcp add --transport http kubeast ${window.location.origin}${mcp.path} --header "Authorization: Bearer $KUBEAST_API_KEY"`}
            </pre>
          </Callout>
        </div>
      )}

      {created && (
        <div ref={createdRef} className="mb-4">
          <Callout tone="positive" data-testid="api-key-created">
            <div className="text-sm text-fg-positive-strong mb-2">
              {tr('apiKeys.onceWarning', 'Copy the key now. It is shown only this once.')}
            </div>
            <div className="flex items-center gap-2">
              <ValueChip mono className="flex-1 self-stretch break-all" data-testid="api-key-value">
                {created.key}
              </ValueChip>
              <ActionButton size="xsmall" data-testid="api-key-copy" onClick={copy} aria-label={t('common.copy', { defaultValue: 'Copy' })}>
                {copied ? <Check className="w-4 h-4 text-fg-positive" /> : <Copy className="w-4 h-4" />}
              </ActionButton>
              <ActionButton size="xsmall" data-testid="api-key-created-dismiss" onClick={() => setCreated(null)}>
                {tr('apiKeys.done', 'Close')}
              </ActionButton>
            </div>
            {copyFailed && (
              <p role="alert" data-testid="api-key-copy-failed" className="mt-2 text-xs text-fg-critical">
                {tr('common.copyFailed', 'Not copied: the browser did not take it. Select the text and copy it yourself.')}
              </p>
            )}
          </Callout>
        </div>
      )}

      {revokedName && <SnackbarNotice message={tr('apiKeys.revoked', 'Revoked: {{name}}', { name: revokedName })} tone="positive" testId="api-key-revoked" onShown={() => setRevokedName(null)} />}

      {keys.length === 0 && keysError ? (
        <ReadFailed error={keysError} onRetry={() => void readKeysAgain()} data-testid="api-keys-failed" />
      ) : keys.length === 0 && keysLoading ? (
        <LoadingSection size={24} testId="api-keys-loading" />
      ) : keys.length === 0 ? (
        <ResultSection size="small" title={tr('apiKeys.empty', 'No keys yet.')} />
      ) : (
        // the keys one person made by hand: left whole, not paged
        <div className="space-y-1.5" data-testid="api-key-list" data-list-bounded="keys a person makes by hand">
          {keys.map((k) => (
            <div key={k.id}>
            <Callout className="px-3 py-2" data-testid={`api-key-row-${k.id}`}>
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm text-fg-neutral break-all">
                    <span className="font-medium">{k.name}</span>
                    <span className="ml-2 font-mono text-xs text-fg-neutral-muted">{k.key_prefix}…</span>
                  </div>
                  <TagGroup
                    size="t2"
                    className="break-words"
                    items={[
                      { label: formatScope(k, allLabel) },
                      { label: k.role_ceiling },
                      { label: tr('apiKeys.expiresAt', 'expires {{time}}', { time: formatWhen(k.expires_at) }) },
                      { label: k.last_used_at
                        ? tr('apiKeys.lastUsed', 'last used {{time}}', { time: formatWhen(k.last_used_at) })
                        : tr('apiKeys.never', 'never used') },
                    ]}
                  />
                </div>
                {confirmRevoke === k.id ? (
                  <div className="flex items-center gap-1 shrink-0">
                    <ActionButton
                      size="xsmall"
                      variant="criticalSolid"
                      data-testid={`api-key-revoke-confirm-${k.id}`}
                      loading={revoke.isPending}
                      disabled={revoke.isPending}
                      onClick={() => revoke.mutate(k.id)}
                    >
                      {tr('apiKeys.confirmRevoke', 'Revoke now')}
                    </ActionButton>
                    <ActionButton size="xsmall" onClick={() => setConfirmRevoke(null)}>
                      {tr('apiKeys.cancel', 'Cancel')}
                    </ActionButton>
                  </div>
                ) : (
                  <ActionButton
                    size="xsmall"
                    data-testid={`api-key-revoke-${k.id}`}
                    onClick={() => { revoke.reset(); setConfirmRevoke(k.id) }}
                    className="shrink-0"
                  >
                    {tr('apiKeys.revoke', 'Revoke')}
                  </ActionButton>
                )}
              </div>
            </Callout>
            {revoke.variables === k.id && <ActionFailure error={revoke.error} action="revoke" testId={`api-key-error-${k.id}`} className="mt-1 px-3 text-xs" />}
            </div>
          ))}
        </div>
      )}

      {open && (
        <Dialog
          size="md"
          title={tr('apiKeys.create', 'Create key')}
          onClose={() => setOpen(false)}
          busy={create.isPending}
          testId="api-key-modal"
          footer={
            <>
              <ActionButton size="small" className="hit-area-40" onClick={() => setOpen(false)} disabled={create.isPending}>
                {tr('apiKeys.cancel', 'Cancel')}
              </ActionButton>
              <ActionButton
                size="small"
                variant="brandSolid"
                data-testid="api-key-submit"
                loading={create.isPending}
                disabled={create.isPending || name.trim() === '' || !daysOk}
                onClick={() => create.mutate(false)}
              >
                {tr('apiKeys.issue', 'Issue key')}
              </ActionButton>
            </>
          }
        >
            <div className="space-y-4">
              <Field label={tr('apiKeys.name', 'Name')} required>
                {(ids) => (
                  <>
                    <TextField
                      {...ids}
                      data-testid="api-key-name"
                      value={name}
                      invalid={nameBlank}
                      onChange={(e) => setName(e.target.value)}
                      maxLength={64}
                      placeholder={tr('apiKeys.namePlaceholder', 'e.g. deploy pipeline')}
                      className="w-full"
                    />
                    {nameBlank && (
                      <p role="alert" data-testid="api-key-name-problem" className="text-t1 text-fg-critical">
                        {tr('apiKeys.nameBlank', 'Enter a name: spaces alone are not one.')}
                      </p>
                    )}
                  </>
                )}
              </Field>
              <Field
                label={<>{tr('apiKeys.expires', 'Expires in (days)')}<span className="ml-1 text-fg-neutral-subtle">{tr('apiKeys.expiresHint', 'up to {{max}}', { max: maxDays })}</span></>}
                required
              >
                {(ids) => (
                  <>
                    <TextField
                      {...ids}
                      data-testid="api-key-days"
                      type="number"
                      min={1}
                      max={maxDays}
                      value={daysText}
                      invalid={!daysOk}
                      onChange={(e) => setDaysText(e.target.value)}
                      className="w-full"
                    />
                    {!daysOk && (
                      <p role="alert" data-testid="api-key-days-problem" className="text-t1 text-fg-critical">
                        {tr('apiKeys.daysRange', 'Enter the expiry as a whole number of days from 1 to {{max}}.', { max: maxDays })}
                      </p>
                    )}
                  </>
                )}
              </Field>
              <Fieldset
                label={tr('apiKeys.clusters', 'Clusters')}
                hint={clusters.length === 0 ? undefined : tr('apiKeys.clustersHint', 'None selected = every cluster you can reach.')}
              >
                {clusters.length === 0 && clustersError ? (
                  // without the list the key cannot be narrowed: said before one is issued
                  <>
                    <ReadFailed error={clustersError} onRetry={() => void readClustersAgain()} data-testid="api-key-clusters-failed" />
                    <p className="text-xs text-fg-warning-contrast" data-testid="api-key-clusters-all">
                      {tr('apiKeys.clustersUnread', 'A key issued now is not narrowed: it reaches every cluster you can reach.')}
                    </p>
                  </>
                ) : clusters.length === 0 ? (
                  <p className="text-xs text-fg-neutral-subtle">{allLabel}</p>
                ) : (
                  <EditorFrame className="space-y-1 p-2" data-testid="api-key-clusters">
                    {clusters.map((c) => (
                      <Checkbox
                        key={c.id}
                        className="break-all"
                        checked={selected.includes(c.id)}
                        onCheckedChange={() => toggle(c.id)}
                        data-testid={`api-key-cluster-${c.id}`}
                        label={<>{c.display_name} <span className="font-mono text-xs text-fg-neutral-subtle">{c.id}</span></>}
                      />
                    ))}
                  </EditorFrame>
                )}
              </Fieldset>
              <Select
                label={tr('apiKeys.ceiling', 'Role ceiling')}
                options={CEILINGS.map((r) => ({ value: r, label: r }))}
                value={ceiling}
                onChange={setCeiling}
                testId="api-key-ceiling"
              />
              <p className="text-xs text-fg-neutral-subtle">
                {tr('apiKeys.ceilingHint', 'The key never exceeds your own role on a cluster.')}
                {mcp?.write_tools && ` ${tr('apiKeys.ceilingHintWrite', 'A Write ceiling also opens the MCP write tools.')}`}
              </p>
              {error && <p className="text-sm text-fg-critical-contrast" data-testid="api-key-error">{error}</p>}
            </div>
        </Dialog>
      )}

      {asking && (
        <IdentityConfirm
          refusal={asking}
          onClose={() => setAsking(null)}
          onConfirmed={() => { setAsking(null); create.mutate(true) }}
          onLeave={() => {
            keepForReauth(heldPerson(), 'apiKey', { name, daysText, selected, ceiling })
            keepReauthReturn(window.location.pathname + window.location.search)
          }}
        />
      )}
    </Card>
  )
}
