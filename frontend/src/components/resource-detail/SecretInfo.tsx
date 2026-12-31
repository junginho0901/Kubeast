import { useState, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Eye, EyeOff, Copy, Check, ShieldCheck, Container, X } from '@/components/ui/icons'
import { copyText } from '@/utils/clipboard'
import { api } from '@/services/api'
import type { ServiceAccountInfo } from '@/services/api'
import { useKubeWatchList } from '@/services/useKubeWatchList'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { openOnPress } from '@/components/openOnPress'
import { applyServiceAccountWatchEvent } from '@/pages/security/serviceaccounts/serviceAccountWatchNormalize'
import { InfoSection, InfoRow, KeyValueTags, EventsSection, StatusBadge, Th, Tx, SectionLoading, SectionEmpty } from './DetailCommon'
import { fmtRel, fmtTs } from './detailFormat'
import { useDetailLabel } from './useDetailLabel'
import { usePagination } from './usePagination'
import { ResourceLink } from './ResourceLink'
import { useResourceDetailOverlay } from '@/hooks/useResourceDetailOverlay'
import { podTableStatus, podStatusTone } from '@/pages/workloads/pods/podHelpers'
import { secretDescribeForAI } from './secretDescribeForAI'
import { useDrawerFollowsObject } from './useDrawerFollowsObject'
import { useDrawerFollowsEvents } from './useDrawerFollowsEvents'
import { useNamespacePodTable } from './useNamespacePodTable'
import { podsCount } from './useServerPods'
import { PodsReadNote } from './PodsReadNote'
import { DescribeFailure, DescribeStale } from './DescribeFailure'
import { Table, TableHead, TableBody } from '@/components/ui/Table'
import { ValueChip } from '@/components/ui/ValueChip'
import { ActionButton } from '@/components/ui/ActionButton'
import { TextField } from '@/components/ui/TextField'
import { IconButton } from '@/components/ui/IconButton'

const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022'

interface Props {
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

export default function SecretInfo({ name, namespace, rawJson }: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const dl = useDetailLabel()
  const { open: openDetail } = useResourceDetail()

  const enabled = !!namespace && !!name

  const usingPods = useNamespacePodTable({
    enabled,
    namespace,
    filter: { secret: name },
    queryKey: ['secret-used-by-pods', namespace, name],
    keeps: (p) => (Array.isArray(p?.secret_refs) ? p.secret_refs : []).includes(name),
  })

  const { data: nsSAs, error: nsSAsError } = useQuery({
    queryKey: ['secret-used-by-sas', namespace, name],
    queryFn: () => api.getServiceAccounts(namespace),
    enabled,
    staleTime: 5_000,
  })
  useKubeWatchList({
    enabled,
    queryKey: ['secret-used-by-sas', namespace, name],
    path: `/api/v1/namespaces/${namespace}/serviceaccounts`,
    query: 'watch=1',
    applyEvent: (prev, event) => applyServiceAccountWatchEvent(prev as ServiceAccountInfo[] | undefined, event),
  })

  const usingSAs =(Array.isArray(nsSAs) ? nsSAs : []).filter((sa: any) => {
    const refs = [
      ...(Array.isArray(sa?.secrets_list) ? sa.secrets_list : []),
      ...(Array.isArray(sa?.image_pull_secrets) ? sa.image_pull_secrets : []),
    ]
    return refs.includes(name)
  })
  const { items: pagedUsingSAs, nav: usingSAsNav } = usePagination(usingSAs, 10)

  const { data: describe, isLoading, error: describeError, dataUpdatedAt } = useQuery({
    queryKey: ['secret-describe', namespace, name],
    queryFn: () => api.describeSecret(namespace, name),
    enabled: !!namespace && !!name,
    retry: false,
  })
  // Its object is not read every ten seconds as the others' are: that read is an audited reveal.
  useDrawerFollowsObject({
    enabled: !!describe,
    describeKey: ['secret-describe', namespace, name],
    path: `/api/v1/namespaces/${namespace}/secrets`,
    name,
  })
  useDrawerFollowsEvents({ describeKey: ['secret-describe', namespace, name], answer: describe, kind: 'Secret', namespace, name })

  useResourceDetailOverlay({ kind: 'Secret', name, namespace, describe: secretDescribeForAI(describe) })

  const meta = (rawJson?.metadata ?? {}) as Record<string, unknown>
  const labels = (describe?.labels as Record<string, string> | undefined) ?? (meta.labels as Record<string, string> | undefined) ?? {}
  const annotations = withoutLastAppliedValues((describe?.annotations as Record<string, string> | undefined) ?? (meta.annotations as Record<string, string> | undefined) ?? {})
  const createdAt = (describe?.created_at as string | undefined) ?? (meta.creationTimestamp as string | undefined)
  const secretType = (describe?.type as string | undefined) ?? (rawJson?.type as string | undefined) ?? '-'
  const dataKeys = useMemo(
    () => (Array.isArray(describe?.data_keys) ? (describe.data_keys as string[]) : []),
    [describe?.data_keys],
  )
  const dataSizes = useMemo(
    () => (describe?.data_sizes as Record<string, number> | undefined) ?? {},
    [describe?.data_sizes],
  )
  // the values as the text they are (the describe answer does not send base64); only who can reveal gets them
  const dataValues = useMemo(
    () => (describe?.data_values as Record<string, string> | undefined) ?? {},
    [describe?.data_values],
  )
  const canReveal = describe?.can_reveal === true
  const immutable = describe?.immutable as boolean | undefined
  const ownerRefs = Array.isArray(describe?.owner_references) ? describe.owner_references as Array<{ kind: string; name: string; uid: string }> : []

  const [dataSearch, setDataSearch] = useState('')
  const [dataPage, setDataPage] = useState(1)
  const DATA_PER_PAGE = 10

  const filteredDataKeys = useMemo(() => {
    if (!dataSearch.trim()) return dataKeys
    const q = dataSearch.toLowerCase()
    return dataKeys.filter((k: string) => k.toLowerCase().includes(q))
  }, [dataKeys, dataSearch])

  const pagedDataKeys = useMemo(() => {
    const start = (dataPage - 1) * DATA_PER_PAGE
    return filteredDataKeys.slice(start, start + DATA_PER_PAGE)
  }, [filteredDataKeys, dataPage])

  const dataTotalPages = Math.max(1, Math.ceil(filteredDataKeys.length / DATA_PER_PAGE))

  const tlsInfo = useMemo(() => {
    if (secretType !== 'kubernetes.io/tls') return null
    try {
      const certSize = dataSizes['tls.crt']
      const keySize = dataSizes['tls.key']
      const isPem = dataValues['tls.crt']?.includes('-----BEGIN CERTIFICATE-----') ?? false
      // a key is there by its name: who cannot reveal gets the names and sizes and no values
      return { certSize, keySize, isPem, hasCert: dataKeys.includes('tls.crt'), hasKey: dataKeys.includes('tls.key') }
    } catch {
      return null
    }
  }, [secretType, dataKeys, dataValues, dataSizes])

  const dockerInfo = useMemo(() => {
    if (secretType !== 'kubernetes.io/dockerconfigjson') return null
    try {
      const raw = dataValues['.dockerconfigjson']
      if (!raw) return null
      const { auths } = JSON.parse(raw) as { auths?: unknown }
      if (!isObject(auths)) return null
      return { registries: Object.entries(auths).map(([address, entry]) => registryRow(address, entry)) }
    } catch {
      return null
    }
  }, [secretType, dataValues])

  if (isLoading) return <SectionLoading label={tr('common.loading', 'Loading…')} />
  // nothing below was read: the bindings, keys and versions come from the describe answer only
  if (describeError && !describe) return <DescribeFailure error={describeError} className="py-4" />

  return (
    <div className="space-y-4">
      <DescribeStale error={describeError} readAt={dataUpdatedAt} />
      <InfoSection title={tr('secretInfo.basicInfo', 'Basic info')}>
        <div className="space-y-2">
          <InfoRow label="Kind" value="Secret" />
          <InfoRow label="Name" value={name} />
          <InfoRow label="Namespace" value={namespace} />
          <InfoRow label={tr('secretInfo.type', 'Type')} value={
            <ValueChip mono data-detail-chip="">
              {secretType}
            </ValueChip>
          } />
          <InfoRow label={tr('secretInfo.created', 'Created')} value={createdAt ? `${fmtTs(createdAt)} (${fmtRel(createdAt)})` : '-'} />
          {describe?.uid && <InfoRow label="UID" value={<span className="font-mono text-xs break-all">{describe.uid}</span>} />}
          {describe?.resource_version && <InfoRow label="Resource version" value={<span className="font-mono text-xs">{describe.resource_version}</span>} />}
          {immutable !== undefined && (
            <InfoRow label={tr('secretInfo.immutable', 'Immutable')} value={immutable ? 'Yes' : 'No'} />
          )}
          <InfoRow label={tr('secretInfo.dataKeys', 'Data keys')} value={String(describe?.data_count ?? dataKeys.length)} />
        </div>
      </InfoSection>

      {tlsInfo && (
        <InfoSection title={tr('secretInfo.tlsCertInfo', 'TLS certificate info')}>
          <div className="space-y-2">
            <InfoRow label={tr('secretInfo.type', 'Type')} value={
              <ValueChip mono data-detail-chip="" tone="positive" className="items-center gap-1.5">
                <ShieldCheck className="w-3 h-3" /> TLS
              </ValueChip>
            } />
            <InfoRow label="tls.crt" value={
              <span className="text-xs text-fg-neutral">
                {tlsInfo.hasCert ? (
                  <>
                    {tlsInfo.certSize !== undefined && <span className="font-mono">{dl('{{n}} bytes', { n: tlsInfo.certSize })}</span>}
                    {tlsInfo.isPem && <span className="ml-2 text-xs text-fg-positive/80"><Tx>(PEM format)</Tx></span>}
                  </>
                ) : <span className="text-fg-neutral-subtle italic"><Tx>not present</Tx></span>}
              </span>
            } />
            <InfoRow label="tls.key" value={
              <span className="text-xs text-fg-neutral">
                {tlsInfo.hasKey ? (
                  tlsInfo.keySize !== undefined ? <span className="font-mono">{dl('{{n}} bytes', { n: tlsInfo.keySize })}</span> : <span><Tx>present</Tx></span>
                ) : <span className="text-fg-neutral-subtle italic"><Tx>not present</Tx></span>}
              </span>
            } />
            <div className="mt-1 px-1">
              <p className="text-xs text-fg-neutral-subtle italic">
                {tr('secretInfo.tlsHint', 'Use `openssl x509 -in tls.crt -text -noout` for full certificate details.').split('`').map((part, i) => (i % 2 ? <code key={i} className="font-mono">{part}</code> : part))}
              </p>
            </div>
          </div>
        </InfoSection>
      )}

      {dockerInfo && dockerInfo.registries.length > 0 && (
        <InfoSection title={tr('secretInfo.dockerConfigInfo', 'Docker registry info')}>
          <div className="space-y-2">
            <InfoRow label={tr('secretInfo.type', 'Type')} value={
              <ValueChip mono data-detail-chip="" className="items-center gap-1.5">
                <Container className="w-3 h-3" /> Docker Config
              </ValueChip>
            } />
            <InfoRow label={tr('secretInfo.registries', 'Registries')} value={
              <div className="space-y-1">
                {dockerInfo.registries.map((reg) => (
                  <div key={reg.address} className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono text-fg-neutral break-all">{reg.url}</span>
                    {reg.username && (
                      <span className="text-xs text-fg-neutral-muted">
                        ({tr('secretInfo.user', 'user')}: <span className="font-mono text-fg-neutral">{reg.username}</span>)
                      </span>
                    )}
                  </div>
                ))}
              </div>
            } />
          </div>
        </InfoSection>
      )}

      <InfoSection title={`${tr('secretInfo.data', 'Data')} (${filteredDataKeys.length}${dataSearch ? ` / ${dataKeys.length}` : ''})`}>
        {!canReveal && (
          <p className="text-xs text-fg-warning/80 mb-2">{tr('secretInfo.maskedHint', 'Values are hidden without the resource.secret.reveal permission.')}</p>
        )}

        {dataKeys.length > DATA_PER_PAGE && (
          <div className="mb-2">
            <TextField
              placeholder={tr('secretInfo.searchKeys', 'Search keys…')}
              value={dataSearch}
              onChange={(e) => { setDataSearch(e.target.value); setDataPage(1) }}
              size="small"
              className="w-full"
            />
          </div>
        )}

        {pagedDataKeys.length > 0 ? (
          <div className="space-y-1">
            {pagedDataKeys.map((key: string) => (
              <SecretDataRow
                key={key}
                dataKey={key}
                size={dataSizes[key]}
                value={dataValues[key]}
                canReveal={canReveal}
              />
            ))}
          </div>
        ) : dataSearch ? (
          <SectionEmpty>{tr('common.noSearchResults', 'No results found.')}</SectionEmpty>
        ) : (
          <SectionEmpty />
        )}

        {filteredDataKeys.length > DATA_PER_PAGE && (
          <div className="flex items-center justify-between mt-2">
            <span className="text-xs text-fg-neutral-subtle">{dataPage} / {dataTotalPages}</span>
            <div className="flex gap-1">
              <ActionButton size="tiny" onClick={() => setDataPage((p) => Math.max(1, p - 1))} disabled={dataPage <= 1}><Tx>Prev</Tx></ActionButton>
              <ActionButton size="tiny" onClick={() => setDataPage((p) => Math.min(dataTotalPages, p + 1))} disabled={dataPage >= dataTotalPages}><Tx>Next</Tx></ActionButton>
            </div>
          </div>
        )}
      </InfoSection>

      {ownerRefs.length > 0 && (
        <InfoSection title={tr('secretInfo.ownerReferences', 'Owner references')}>
          <div className="space-y-1">
            {ownerRefs.map((ref) => (
              <div key={ref.uid} className="flex flex-wrap items-center gap-2 text-xs">
                <ValueChip mono data-detail-chip="">{ref.kind}</ValueChip>
                <span className="text-fg-neutral font-medium break-all">{ref.name}</span>
              </div>
            ))}
          </div>
        </InfoSection>
      )}

      {enabled && (
        <InfoSection title="Used by Pods ({{n}})" titleValues={{ n: podsCount(usingPods) }}>
          {usingPods.note}
          <PodsReadNote pods={usingPods} />
          {usingPods.unread ? null : usingPods.total === 0 ? (
            <SectionEmpty><Tx>No pod in this namespace directly references this Secret.</Tx></SectionEmpty>
          ) : (
            <div className="overflow-x-auto">
              <Table size="dense">
                <TableHead>
                  <tr>
                    <Th className="text-left py-1">Pod</Th>
                    <Th className="text-left py-1">Status</Th>
                    <Th className="text-left py-1">Ready</Th>
                    <Th className="text-left py-1">Node</Th>
                    <Th className="text-left py-1">Age</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {usingPods.items.map((p) => (
                    <tr
                      key={`${p.namespace}/${p.name}`}
                      className="text-fg-neutral hover:bg-bg-layer-default/40 cursor-pointer"
                      {...openOnPress(() => openDetail({ kind: 'Pod', name: p.name, namespace: p.namespace }))}
                    >
                      <td className="py-1 pr-2 font-mono">{p.name}</td>
                      <td className="py-1 pr-2"><StatusBadge status={podTableStatus(p)} tone={podStatusTone(p)} /></td>
                      <td className="py-1 pr-2">{p.ready ?? '-'}</td>
                      <td className="py-1 pr-2 truncate max-w-[160px]">{p.node_name || '-'}</td>
                      <td className="py-1 pr-2 text-fg-neutral-muted">{fmtRel(p.created_at)}</td>
                    </tr>
                  ))}
                </TableBody>
              </Table>
              {usingPods.nav}
            </div>
          )}
        </InfoSection>
      )}

      {enabled && (
        <InfoSection title="Used by ServiceAccounts ({{n}})" titleValues={{ n: podsCount({ unread: nsSAs === undefined, total: usingSAs.length }) }}>
          <PodsReadNote pods={{ unread: nsSAs === undefined, error: nsSAsError }} list="Used by ServiceAccounts" />
          {nsSAs === undefined ? null : usingSAs.length === 0 ? (
            <SectionEmpty><Tx>No ServiceAccount in this namespace references this Secret.</Tx></SectionEmpty>
          ) : (
            <div className="space-y-1 text-xs text-fg-neutral">
              {pagedUsingSAs.map((sa: any) => {
                const inPull = (sa?.image_pull_secrets ?? []).includes(name)
                const inMount = (sa?.secrets_list ?? []).includes(name)
                const tags: string[] = []
                if (inMount) tags.push('mount')
                if (inPull) tags.push('imagePullSecret')
                return (
                  <div key={`${sa.namespace}/${sa.name}`} className="flex flex-wrap items-center gap-2">
                    <ResourceLink kind="ServiceAccount" name={sa.name} namespace={sa.namespace} />
                    <span className="text-xs text-fg-neutral-muted">({tags.join(', ')})</span>
                  </div>
                )
              })}
              {usingSAsNav}
            </div>
          )}
        </InfoSection>
      )}

      {Object.keys(labels).length > 0 && (
        <InfoSection title="Labels">
          <KeyValueTags data={labels} />
        </InfoSection>
      )}

      {Object.keys(annotations).length > 0 && (
        <InfoSection title="Annotations">
          <KeyValueTags data={annotations} />
        </InfoSection>
      )}

      <EventsSection events={describe?.events} error={describe?.events_error} loading={isLoading} />
    </div>
  )
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// without the spaces, newlines and NULs at either end, which a pasted or piped value picks up
// (trim, not a regular expression: one anchored at the end takes the square of a long run of spaces)
const bare = (text: string) => text.replaceAll('\0', ' ').trim()

// a registry's address and user name show without Show, so neither may carry what Show is for
function registryRow(address: string, entry: unknown): { address: string; url: string; username?: string } {
  const fields = isObject(entry) ? entry : {}
  const { username, password, auth, identitytoken, registrytoken } = fields
  // the user part of an address (user:password@), with or without a scheme
  const url = address.replace(/^((?:[a-z][a-z0-9+.-]*:)?\/\/)?[^]*@/i, '$1')
  if (typeof username !== 'string' || !username) return { address, url }
  const fromAuth = passwordOfAuth(auth)
  const text = (v: unknown) => (typeof v === 'string' ? bare(v) : '')
  const passwords = [text(password), text(fromAuth)]
  const others = [...passwords, text(identitytoken), text(registrytoken)]
  // beside x-oauth-basic, or with no other secret in the entry, the user name is taken for the token
  const tokenAsName = passwords.includes('x-oauth-basic') || !others.some((v) => v !== '' && v !== 'x-oauth-basic')
  const name = bare(username)
  return { address, url, username: tokenAsName || [text(auth), ...others].includes(name) ? MASK : username }
}

// auth is base64 of "user:password"
function passwordOfAuth(auth: unknown): string | undefined {
  if (typeof auth !== 'string') return undefined
  try {
    const pair = new TextDecoder().decode(Uint8Array.from(atob(auth), (c) => c.charCodeAt(0)))
    return pair.slice(pair.indexOf(':') + 1)
  } catch {
    return undefined
  }
}

// kubectl apply keeps the Secret it applied in this annotation, values included: it reads as the describe answer gives
// it (***), also from the object read before that answer, so a value shows only under Show.
const LAST_APPLIED = 'kubectl.kubernetes.io/last-applied-configuration'
function withoutLastAppliedValues(annotations: Record<string, string>): Record<string, string> {
  return LAST_APPLIED in annotations ? { ...annotations, [LAST_APPLIED]: '***' } : annotations
}

function SecretDataRow({ dataKey, size, value, canReveal }: { dataKey: string; size?: number; value?: string; canReveal: boolean }) {
  const dl = useDetailLabel()
  const { t } = useTranslation()
  const [visible, setVisible] = useState(false)
  const [copied, setCopied] = useState(false)
  const [notCopied, setNotCopied] = useState(false)
  const sizeStr = size !== undefined ? dl('{{n}} bytes', { n: size }) : ''
  // the server sends a value as text, each byte that is no UTF-8 as U+FFFD (3 bytes): the length then differs from the value's
  const notText = useMemo(() => value !== undefined && size !== undefined && new TextEncoder().encode(value).length !== size, [value, size])

  // the result stays beside the button until the next press, as a pressed button's result does on every screen
  const handleCopy = async () => {
    if (!value) return
    const ok = await copyText(value)
    setCopied(ok)
    setNotCopied(!ok)
  }

  return (
    <div data-detail-card="" className="border-b border-stroke-neutral-muted last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-2 py-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="font-mono text-xs text-fg-neutral break-all">{dataKey}</span>
          {sizeStr && <span className="text-xs text-fg-neutral-subtle shrink-0">{sizeStr}</span>}
        </div>
        <div className="flex items-center gap-1 shrink-0 ml-2">
          {!canReveal ? (
            <span className="font-mono text-xs text-fg-neutral-subtle">{MASK}</span>
          ) : (
            <>
              {!visible && (
                <span className="font-mono text-xs text-fg-neutral-muted">{MASK}</span>
              )}
              <IconButton
                size="tiny"
                onClick={() => setVisible((v) => !v)}
                aria-label={dl(visible ? 'Hide' : 'Show')}
                title={dl(visible ? 'Hide' : 'Show')}
                icon={visible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              />
              {canReveal && value && !notText && (
                <IconButton
                  size="tiny"
                  onClick={handleCopy}
                  aria-label={notCopied ? t('common.copyFailed', { defaultValue: 'Not copied: the browser did not take it. Select the text and copy it yourself.' }) : dl('Copy value')}
                  title={notCopied ? t('common.copyFailed', { defaultValue: 'Not copied: the browser did not take it. Select the text and copy it yourself.' }) : dl('Copy value')}
                  icon={copied ? <Check className="w-3.5 h-3.5 text-fg-positive" /> : notCopied ? <X className="w-3.5 h-3.5 text-fg-critical" /> : <Copy className="w-3.5 h-3.5" />}
                />
              )}
              {(copied || notCopied) && (
                <span role="status" data-testid="secret-copy-result" className={`text-t1 ${copied ? 'text-fg-positive-contrast' : 'text-fg-critical'}`}>
                  {copied ? t('common.copied', { defaultValue: 'Copied' }) : t('common.notCopied', { defaultValue: 'Not copied' })}
                </span>
              )}
            </>
          )}
        </div>
      </div>
      {visible && canReveal && value !== undefined && (
        <div className="px-3 pb-2 border-t border-stroke-neutral-muted">
          {notText ? (
            <p className="text-xs text-fg-neutral-muted italic mt-1.5">{t('secretInfo.notText')}</p>
          ) : <pre className="text-xs text-fg-neutral whitespace-pre-wrap wrap-break-word mt-1.5 max-h-[200px] overflow-y-auto font-mono">
            {value || <span className="text-fg-neutral-muted italic"><Tx>(empty)</Tx></span>}
          </pre>}
        </div>
      )}
    </div>
  )
}
