import { isClusterGone } from '@/utils/clusterGone'
import { Suspense, useState, useEffect, useContext, useId, useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import PanelFrame from '@/components/ui/PanelFrame'
import { useResourceDetail } from './ResourceDetailContext'
import { useCanI } from '@/hooks/useCanCreate'
import { usePermission } from '@/hooks/usePermission'
import { useCluster } from '@/contexts/ClusterContext'
import { useAIContext } from '@/hooks/useAIContext'
import { LayerContext } from '@/hooks/menuLayer'
import { useModalStackEntry } from '@/hooks/useModalStack'
import { buildResourceLink } from '@/utils/resourceLink'
import { api } from '@/services/api'
import {
  TabId,
  WORKLOAD_KINDS,
  NETWORK_KINDS,
  CONFIG_STORAGE_KINDS,
  SELF_LOADING_KINDS,
  UNRESOLVABLE_KINDS,
  decodeSecretYaml,
} from './resource-detail/utils'
import { useResourceDelete } from './resource-detail/useResourceDelete'
import { PodDeleteChoice } from './resource-detail/PodDeleteChoice'
import { allowedMode, graceIsOver, hasNoController, isTerminating, removalShut, seenState, type PodRemovalMode } from './resource-detail/podRemoval'
import CurrentClusterMark from './CurrentClusterMark'
import { useSeenCreated } from './resource-detail/useSeenCreated'
import { useDrawerFocus } from './resource-detail/drawerFocus'
import { drawerKeydown } from './resource-detail/drawerDialog'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { argoAppUrl, detectArgoApp } from './resource-detail/gitops'
import { useResourceYaml } from './resource-detail/useResourceYaml'
import { ResourceDetailHeader } from './resource-detail/ResourceDetailHeader'
import { WorkloadActionButtons } from './resource-detail/workload-actions/WorkloadActionButtons'
import { WORKLOAD_RESTART_PERMISSION, workloadActionsFor } from './resource-detail/workload-actions/workloadActions'
import YamlEditor from './YamlEditor'
import { useDock } from './dock/DockContext'
import { DockWindowContext } from './dock/DockWindowContext'
import { apiParam, fromParam, toParam } from './detailParam'
import YamlPreviewModal from './resource-detail/YamlPreviewModal'
import { ActionButton } from './ui/ActionButton'
import { Callout } from './ui/Callout'
import { Dialog } from './ui/Dialog'
import { LoadingSection } from './ui/LoadingSection'
import { TypeToConfirm, WarningBox } from './ui/AlertDialog'
import { systemObject, type SystemReason } from './resource-detail/systemObject'
import { customResourceTarget, deletePermissionName, editPermissionName, deleteTarget, drawerObjectKey, needsCustomResourceLookup, objectResourceType } from './resource-detail/crDetail'
import { drawerObjectLayer, followsObjectForChat, objectReadInterval } from './resource-detail/drawerObjectLayer'
import { drawerBody, useDrawerFollowsRead } from './resource-detail/useDrawerFollowsRead'
import { DrawerObjectReadContext } from './resource-detail/drawerObjectRead'
import { ObjectUnreadable } from './resource-detail/DetailCommon'
import { DescribeFailure } from './resource-detail/DescribeFailure'
import { useConfirm, useShownSignal } from '@/services/confirm'
import type { DrawerTab, DrawerTabAccess } from '@/modules/contract'

import NodeInfo from './resource-detail/NodeInfo'
import NamespaceInfo from './resource-detail/NamespaceInfo'
import PodInfo from './resource-detail/PodInfo'
import WorkloadInfo from './resource-detail/WorkloadInfo'
import NetworkInfo from './resource-detail/NetworkInfo'
import ServiceInfo from './resource-detail/ServiceInfo'
import GatewayInfo from './resource-detail/GatewayInfo'
import GatewayClassInfo from './resource-detail/GatewayClassInfo'
import HTTPRouteInfo from './resource-detail/HTTPRouteInfo'
import GRPCRouteInfo from './resource-detail/GRPCRouteInfo'
import ReferenceGrantInfo from './resource-detail/ReferenceGrantInfo'
import BackendTLSPolicyInfoComp from './resource-detail/BackendTLSPolicyInfo'
import DeviceClassInfoComp from './resource-detail/DeviceClassInfo'
import ResourceClaimInfoComp from './resource-detail/ResourceClaimInfo'
import ResourceClaimTemplateInfoComp from './resource-detail/ResourceClaimTemplateInfo'
import ResourceSliceInfoComp from './resource-detail/ResourceSliceInfo'
import ConfigStorageInfo from './resource-detail/ConfigStorageInfo'
import ServiceAccountInfo from './resource-detail/ServiceAccountInfo'
import RoleInfo from './resource-detail/RoleInfo'
import RoleBindingInfo from './resource-detail/RoleBindingInfo'
import ClusterRoleInfo from './resource-detail/ClusterRoleInfo'
import ClusterRoleBindingInfo from './resource-detail/ClusterRoleBindingInfo'
import ConfigMapInfo from './resource-detail/ConfigMapInfo'
import SecretInfo from './resource-detail/SecretInfo'
import HPAInfo from './resource-detail/HPAInfo'
import VPAInfo from './resource-detail/VPAInfo'
import PDBInfo from './resource-detail/PDBInfo'
import PriorityClassInfo from './resource-detail/PriorityClassInfo'
import RuntimeClassInfo from './resource-detail/RuntimeClassInfo'
import LeaseInfo from './resource-detail/LeaseInfo'
import ResourceQuotaInfo from './resource-detail/ResourceQuotaInfo'
import LimitRangeInfo from './resource-detail/LimitRangeInfo'
import WebhookConfigInfo from './resource-detail/WebhookConfigInfo'
import AdmissionPolicyInfo from './resource-detail/AdmissionPolicyInfo'
import CRDInfo from './resource-detail/CRDInfo'
import CustomResourceInstanceInfo from './resource-detail/CustomResourceInstanceInfo'
import GenericInfo from './resource-detail/GenericInfo'
import PolicyViolations from './resource-detail/PolicyViolations'
import { violationsAfterInfo, violationsApiVersion } from './resource-detail/violationsView'
import { failureText } from '@/utils/failureText'
import { SnackbarContext } from '@/components/ui/snackbarContext'
import { isClusterCredentialsRefused } from '@/utils/clusterRefused'

const SYSTEM_REASON_EN: Record<SystemReason, string> = {
  immortalNamespace: 'Kubernetes keeps this namespace.',
  systemNamespace: 'It belongs to a Kubernetes system namespace (kube-system, kube-public, kube-node-lease).',
  node: 'It is a node of the cluster.',
  crd: 'Deleting a CustomResourceDefinition deletes every object of its kind.',
  helm: 'Helm manages it: the next upgrade recreates it or the release drifts.',
  bootstrap: 'It is part of the Kubernetes default RBAC (kubernetes.io/bootstrapping).',
  systemRbac: 'It is a system permission (system:*, cluster-admin).',
}

// tabs: the drawer's tabs the module registry gives (LazyResourceDetailDrawer); this drawer draws Info and YAML
export default function ResourceDetailDrawer({ tabs, access }: { tabs: readonly DrawerTab[]; access?: DrawerTabAccess }) {
  const { t } = useTranslation()
  const { target: asked, close, goBack, canGoBack } = useResourceDetail()
  // An object named with an apiVersion of another group than its Kind's drawer (a second group's Widget, opened from
  // Advanced Search, the Timeline or a link) is a custom resource when a CRD of that group serves the Kind.
  const crLookup = !!asked && needsCustomResourceLookup(asked)
  const { data: crds, isLoading: crdsLoading } = useQuery({
    queryKey: ['custom-resources', 'crds'],
    queryFn: () => api.getCRDs(false),
    enabled: crLookup,
    staleTime: 60_000,
    retry: false,
  })
  const resolving = crLookup && crdsLoading
  const target = useMemo(() => (asked && crLookup ? customResourceTarget(asked, crds) : asked), [asked, crLookup, crds])
  // drawn in a Dock window: no modal, no backdrop, no keys of its own, and the focus is the window's
  const dockWindow = useContext(DockWindowContext)
  const { openDetail } = useDock()
  const editRef = useRef<{ text: string; opened: string } | null>(null)
  const { isTop: isTopModal, zIndex } = useModalStackEntry(!!target && !dockWindow)
  const [tabAsked, setTabAsked] = useState<TabId>(() => (dockWindow ? (dockWindow.draft() ? 'yaml' : dockWindow.tab) : 'info'))
  const setTab = (next: TabId) => {
    setTabAsked(next)
    dockWindow?.setTab(next)
  }
  // a save's line names the object it saved: one that ends after the drawer moved on is not shown on the next object
  const [applyToast, setApplyToast] = useState<{ of: string; type: 'success' | 'error'; message: string } | null>(null)
  const contentScrollRef = useRef<HTMLDivElement | null>(null)

  const ns = target?.namespace
  const name = target?.name ?? ''
  const kind = target?.kind ?? ''
  const objectId = target ? drawerObjectKey(target) : ''
  const shownId = useRef(objectId)
  shownId.current = objectId
  // an edit is one object's: Pin must not take it to another
  useEffect(() => { editRef.current = null }, [objectId])
  // The generic custom-resource drawer shows the object's own kind when the caller passes it.
  const crKind = kind === 'CustomResourceInstance' ? target?.rawJson?.kind : undefined
  const displayKind = typeof crKind === 'string' && crKind ? crKind : kind
  // Admission policies are read-only in Kubeast (no delete route); the YAML tab is the shared path.
  const readOnlyKind = kind === 'ValidatingAdmissionPolicy' || kind === 'MutatingAdmissionPolicy'
  // the cluster's answer too, as the create buttons: the Write role's edit cannot delete cluster-scoped objects,
  // Roles, Endpoints or quotas; hidden while a custom resource's CRD is looked up and while the cluster is asked
  const mayDelete = useCanI(`resource.${deletePermissionName(kind, target?.rawJson)}.delete`, 'delete',
    readOnlyKind || resolving ? undefined : deleteTarget(kind, ns, name, target?.rawJson))
  const canDelete = !readOnlyKind && !resolving && mayDelete
  const panelRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLHeadingElement | null>(null)
  const labelId = useId()
  const deleteMessageId = useId()
  const focusListOnClose = useDrawerFocus(objectId, panelRef, titleRef, dockWindow ? null : undefined)
  // what the drawer said of an object leaves with it
  const snackbar = useContext(SnackbarContext)
  // a window's notices are its own: a drawer closing does not take them, nor the other way round
  const noticePrefix = dockWindow ? `detail-window:${dockWindow.instance}:` : 'drawer:'
  const yamlNoticeKey = `${noticePrefix}yaml:${objectId}`
  useEffect(() => () => snackbar?.clear(noticePrefix), [objectId, snackbar, noticePrefix])

  const {
    deleteDialogOpen,
    setDeleteDialogOpen,
    deleteError,
    setDeleteError,
    deleteObject,
    deletePending,
    pdb,
    evictRefusal,
  } = useResourceDelete({
    target: target ? { kind: target.kind, namespace: target.namespace ?? null, name: target.name, apiVersion: target.apiVersion, rawJson: (target as any).rawJson } : null,
    // the object the drawer was opened on is gone with its row: the focus goes to the list
    close: () => {
      if (!canGoBack) focusListOnClose()
      close()
    },
  })
  // the Delete window is for the object it was opened on: the drawer moved to another (back, forward, a link) closes it
  const [deleteFor, setDeleteFor] = useState('')
  if (deleteDialogOpen && deleteFor !== objectId) setDeleteDialogOpen(false)
  const features = useClusterFeatures().data
  // features.admissionPolicies.readOnly: the server refuses a policy apply, so the editor stays read-only too.
  const policyLocked = !!features?.admissionPolicies?.readOnly &&
    ['ValidatingAdmissionPolicy', 'ValidatingAdmissionPolicyBinding', 'MutatingAdmissionPolicy', 'MutatingAdmissionPolicyBinding'].includes(kind)
  // the cluster's and the server's answer for this object, as Delete above
  const mayEdit = useCanI(`resource.${editPermissionName(kind, target?.rawJson)}.edit`, 'patch',
    readOnlyKind || resolving ? undefined : deleteTarget(kind, ns, name, target?.rawJson))
  // the Restart key, with the same answer of the cluster: a workload's Restart button alone
  const mayRestart = useCanI(WORKLOAD_RESTART_PERMISSION, 'patch',
    readOnlyKind || resolving ? undefined : deleteTarget(kind, ns, name, target?.rawJson))
  const workloadButtons = workloadActionsFor(kind, (permission) => (permission === WORKLOAD_RESTART_PERMISSION ? mayRestart : mayEdit))
  const canEditYaml = mayEdit && !policyLocked
  const { has: hasPermission } = usePermission()
  // A tab a module registers is in the row only where its `when` says yes for this object, from the cluster's sources and
  // the person's keys the shell worked out (`access`); with none given the tab is not in the row. The tab asked for that
  // this drawer does not show now (another object, a source gone) is Info.
  const { currentCluster } = useCluster()
  const shownTabs = useMemo(
    () => tabs.filter((x) => !x.when || (!!access && x.when({ kind, namespace: ns ?? undefined, obs: access.obs, can: access.can }))),
    [tabs, kind, ns, access],
  )
  const tab = shownTabs.some((x) => x.id === tabAsked) ? tabAsked : 'info'

  const {
    yamlData,
    yamlLoading,
    yamlFetching,
    yamlError,
    setYamlRefreshNonce,
    isYamlDirty,
    setIsYamlDirty,
    handleApplyYaml,
    handlePreviewYaml,
    invalidateAfterApply,
  } = useResourceYaml({
    target: target ? { kind: target.kind, namespace: target.namespace ?? null, name: target.name, apiVersion: target.apiVersion, rawJson: (target as any).rawJson } : null,
    tab,
    canEditYaml,
  })

  // The Argo CD guard reads annotations, which the list pages' summarized
  // rawJson does not carry: fetch the full object for the badge when needed.
  const argoCfg = features?.gitops?.argocd
  const rawJsonLacksAnnotations = !!target?.rawJson && !((target.rawJson as Record<string, unknown>).metadata as Record<string, unknown> | undefined)?.annotations
  // the delete window's system-object check reads labels and annotations too
  const needsRawJsonFetch = !!target && !resolving
    && (!target.rawJson || ((!!argoCfg?.enabled || deleteDialogOpen) && rawJsonLacksAnnotations))
    && !SELF_LOADING_KINDS.has(kind)
    && !UNRESOLVABLE_KINDS.has(kind)
    && !!name

  // The floating chat is told the object as it is now, not the row the list had when the drawer opened. A view inside that
  // watches its object reads this when the object changes; without a watch that answers it is read on the clock.
  const followsForChat = !!target && tab === 'info' && !resolving && !!name && followsObjectForChat(kind)
  const [objectWatchAnswers, setObjectWatchAnswers] = useState(false)
  // a kind with no drawer of its own is read in the group the caller or its row named, and kept under it
  const objectType = target ? objectResourceType(target) : ''
  const objectKey = useMemo(() => ['resource-json', kind, ns, name, objectType], [kind, ns, name, objectType])
  const objectRead = useMemo(() => (followsForChat ? { key: objectKey, setWatchAnswers: setObjectWatchAnswers } : null), [followsForChat, objectKey])
  // Node, Namespace and a custom resource are loaded by their own views: the object is read here for Argo CD's marks
  const argoRead = !!argoCfg?.enabled && !!name && !resolving && (SELF_LOADING_KINDS.has(kind) || UNRESOLVABLE_KINDS.has(kind))
  const { data: fetchedRawJson, dataUpdatedAt: rawJsonReadAt, isFetching: rawJsonFetching, error: rawJsonError } = useQuery({
    queryKey: objectKey,
    queryFn: () => api.getResourceJson(objectType, name, ns || undefined),
    enabled: needsRawJsonFetch || followsForChat || argoRead,
    staleTime: 30_000,
    refetchInterval: (query) => objectReadInterval(followsForChat, query.state.error, objectWatchAnswers),
    // 403 and 404 are answers: the notice comes now, not a second later after asking again
    retry: (failures, error) => failures < 1 && !isClusterCredentialsRefused(error) && ![403, 404].includes((error as { response?: { status?: number } }).response?.status ?? 0),
  })

  // The body follows the read above, which goes on for the floating chat: no request of its own, none while nothing changes.
  const effectiveRawJson = useMemo(() => drawerBody(kind, target?.rawJson, fetchedRawJson, rawJsonReadAt, target?.openedAt),
    [kind, target?.rawJson, fetchedRawJson, rawJsonReadAt, target?.openedAt])
  useDrawerFollowsRead(kind, ns, name, fetchedRawJson)
  // Opened by link with nothing from a list: an object that is gone (404) or out of the caller's reach (403) says
  // so, instead of an empty object with a delete button.
  const loadStatus = needsRawJsonFetch && !target?.rawJson ? (rawJsonError as { response?: { status?: number } } | null)?.response?.status : undefined
  const unreadable = loadStatus === 403 || loadStatus === 404
  // ...and its Delete waits for that read, so a gone or refused object does not flash one
  const linkPending = needsRawJsonFetch && !target?.rawJson && fetchedRawJson === undefined && !rawJsonError
  // Argo CD guard: an object an Application manages is badged; in block mode
  // the console's write buttons are off (k8s-service refuses them anyway).
  const argoObject = (fetchedRawJson ?? effectiveRawJson) as Record<string, unknown> | undefined
  // the marks name the object's own Kind, not the drawer's word for a custom resource
  const argoManaged = detectArgoApp(argoObject, kind === 'CustomResourceInstance' ? String(argoObject?.kind ?? '') : kind, argoCfg)
  const argoBlocked = !!argoManaged && argoCfg?.mode === 'block'
  const argo = argoCfg?.enabled ? { managed: argoManaged, url: argoManaged ? argoAppUrl(argoCfg, argoManaged.app) : null, blocked: argoBlocked } : undefined
  const argoWarnText = t('common.gitops.confirm', { app: argoManaged?.app ?? '', defaultValue: 'Argo CD application "{{app}}" manages this object; a change made here is reverted on the next sync. Change it in Git instead. Continue anyway?' })
  const confirm = useConfirm()
  const shownSignal = useShownSignal(objectId)
  const appliedRef = useRef({ kept: 0, unchanged: false })
  const handleApplyYamlGuarded = async (rawYaml: string, opened: string) => {
    snackbar?.clear(yamlNoticeKey)
    setApplyToast(null)
    appliedRef.current = { kept: 0, unchanged: false }
    if (argoManaged && !argoBlocked && !(await confirm({ title: t('common.gitops.confirmTitle', { defaultValue: 'Managed by Argo CD' }), message: argoWarnText, confirmLabel: t('common.gitops.applyAnyway', { defaultValue: 'Apply anyway' }), signal: shownSignal() }))) return false
    appliedRef.current = await handleApplyYaml(rawYaml, opened)
    return true
  }

  // re-QA #38: system objects ask for the name; the namespaces the API server keeps get a notice
  const system = systemObject(kind, ns, name, ((fetchedRawJson ?? effectiveRawJson) as { metadata?: { labels?: Record<string, string>; annotations?: Record<string, string> } } | undefined)?.metadata)
  const systemMetaPending = deleteDialogOpen && rawJsonLacksAnnotations && !fetchedRawJson && rawJsonFetching
  const [typedName, setTypedName] = useState('')
  // How a pod is removed: Delete, Evict (Delete when the cluster refused the caller an eviction) or, for a pod stuck
  // Terminating, Force delete. Owners are read from the whole object only: a list row's summary may not carry them.
  const [podModeChosen, setPodModeChosen] = useState<{ of: string; mode: PodRemovalMode }>({ of: '', mode: 'delete' })
  const podObject = (fetchedRawJson ?? (rawJsonLacksAnnotations ? undefined : effectiveRawJson)) as { metadata?: { ownerReferences?: Array<{ controller?: boolean | null }>; deletionTimestamp?: string } } | undefined
  const podTerminating = kind === 'Pod' && isTerminating((target?.rawJson as { status?: unknown } | undefined)?.status as string | undefined, podObject?.metadata?.deletionTimestamp)
  const podGraceOver = graceIsOver(podObject?.metadata?.deletionTimestamp, Date.now())
  const podMode: PodRemovalMode = kind === 'Pod'
    ? allowedMode(podModeChosen.of === objectId ? podModeChosen.mode : 'delete', podTerminating, podGraceOver)
    : 'delete'
  // an Evict the cluster refused stays chosen and shut: the person picks Delete themselves
  const podShut = removalShut(podMode, evictRefusal !== null)
  const metaOfPod = (fetchedRawJson ?? effectiveRawJson) as { metadata?: { creationTimestamp?: string }; created_at?: string } | undefined
  const podCreatedRead = useSeenCreated(deleteDialogOpen && kind === 'Pod', objectId, metaOfPod?.metadata?.creationTimestamp ?? metaOfPod?.created_at)
  const podSeen = seenState(podCreatedRead, !rawJsonError && (rawJsonFetching || !metaOfPod))
  const podCreated = podCreatedRead
  const typeName = system.reasons.length > 0 || podMode === 'force'


  // 플로팅 AI 위젯용 오버레이 스냅샷 (Info/YAML 2탭만)
  const aiSnapshot = useMemo(() => {
    if (!target) return null
    // a custom resource's drawer is named by its own Kind and group
    const cr = kind === 'CustomResourceInstance' ? (target.rawJson as { kind?: string; group?: string; version?: string } | undefined) : undefined
    const link = cr?.kind && cr.group && cr.version ? buildResourceLink(cr.kind, ns, name, `${cr.group}/${cr.version}`) : buildResourceLink(kind, ns, name)
    const base = {
      kind,
      name,
      namespace: ns,
      active_tab: tab,
      ...(link ? { _link: link } : {}),
    }
    // A Secret's values never go to the model, even from a user who may reveal
    // them on screen; the server strips them again (defense in depth).
    const isSecret = kind.toLowerCase() === 'secret'
    if (tab === 'yaml') {
      const yamlText = isSecret ? '' : typeof yamlData?.yaml === 'string' ? yamlData.yaml : ''
      const truncated = yamlText.length > 4096 ? yamlText.slice(0, 4096) + '\n... (truncated) ...' : yamlText
      return {
        source: 'ResourceDetailDrawer' as const,
        summary: `${kind} ${name}${ns ? ` (${ns})` : ''} detail — YAML tab`,
        data: { ...base, yaml: isSecret ? '(secret data omitted)' : truncated },
      }
    }
    if (tab !== 'info') {
      return {
        source: 'ResourceDetailDrawer' as const,
        summary: `${kind} ${name}${ns ? ` (${ns})` : ''} detail — ${tab} tab`,
        data: base,
      }
    }
    // info tab
    return {
      source: 'ResourceDetailDrawer' as const,
      summary: `${kind} ${name}${ns ? ` (${ns})` : ''} detail — Info tab`,
      data: {
        ...base,
        ...drawerObjectLayer({
          row: target.rawJson,
          // a read made for Argo CD's marks alone is not the chat's
          live: argoRead ? undefined : fetchedRawJson,
          secret: isSecret,
          readStatus: argoRead ? undefined : (rawJsonError as { response?: { status?: number } } | null)?.response?.status,
        }),
      },
    }
  }, [target, tab, kind, name, ns, yamlData, fetchedRawJson, rawJsonError, argoRead])

  useAIContext(aiSnapshot, [aiSnapshot])
  useAIContext(deleteDialogOpen && target ? {
    source: 'DeleteConfirm',
    part: false,
    summary: `delete confirm window — ${displayKind} ${ns ? `${ns}/` : ''}${name}`,
    data: { action: 'delete', kind: displayKind, namespace: ns, name, error: deleteError || undefined },
  } : null, [deleteDialogOpen, target, displayKind, ns, name, deleteError])



  const confirmDiscardYaml = async () => {
    if (!isYamlDirty) return true
    const discard = await confirm({
      title: t('common.yamlUnsavedTitle', { defaultValue: 'Unsaved YAML' }),
      message: t('common.yamlUnsaved', { defaultValue: 'You have unsaved YAML changes. Discard them?' }),
      confirmLabel: t('common.discard', { defaultValue: 'Discard' }),
      danger: true,
      signal: shownSignal(),
    })
    if (discard) keepEdit(null)
    return discard
  }

  const keepEdit = (edit: { text: string; opened: string } | null) => {
    // a late save answer of an object moved away from has nothing to say of this one's edit
    if (objectId !== shownId.current) return
    editRef.current = edit
    dockWindow?.setDraft(edit)
  }

  const resetDrawerState = () => {
    setTab('info')
    setIsYamlDirty(false)
    setApplyToast(null)
    setYamlRefreshNonce(0)
  }

  // the object as the address would name it: with no such name there is nothing to open it by in a window
  const pinParam = asked ? toParam(asked) : ''
  const pinApi = asked ? apiParam(asked) : ''
  const pin = dockWindow || !asked || !fromParam(pinParam, pinApi || null) ? undefined : () => {
    const spec = { kind: pinParam.split('/')[0], namespace: asked.namespace, name: asked.name, param: pinParam, api: pinApi }
    // openDetail closes the drawer (the window has the edit, so nothing is asked); a refused Pin leaves it as it is
    if (openDetail(currentCluster ?? '', spec, tab, editRef.current)) resetDrawerState()
  }

  const handleClose = async () => {
    if (!(await confirmDiscardYaml())) return
    close()
    resetDrawerState()
  }
  // The keydown effect reads the latest handler through a ref, so the listener
  // is not re-registered on every render.
  const handleCloseRef = useRef(handleClose)
  useEffect(() => {
    handleCloseRef.current = handleClose
  })

  const handleTabChange = async (next: TabId) => {
    if (tab === next) return
    if (tab === 'yaml' && !(await confirmDiscardYaml())) return
    setTab(next)
  }

  const hasTarget = !!target
  useEffect(() => {
    if (!hasTarget) return
    const el = contentScrollRef.current
    if (!el) return
    el.scrollTop = 0
    el.scrollLeft = 0
  }, [hasTarget, target?.kind, target?.namespace, target?.name, tab])

  useEffect(() => {
    if (!target || dockWindow) return
    const onKeyDown = drawerKeydown(() => panelRef.current, isTopModal, () => handleCloseRef.current(), document)
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [target, isYamlDirty, isTopModal, dockWindow])


  if (!target) return null

  const renderInfoContent = () => {
    if (resolving) return <LoadingSection size={24} />
    if (kind === 'Node') return <NodeInfo name={name} />
    if (kind === 'Namespace') return <NamespaceInfo name={name} />
    if (kind === 'Pod' && ns) return <PodInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'Service' && ns) return <ServiceInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'Gateway' && ns) return <GatewayInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'GatewayClass') return <GatewayClassInfo name={name} rawJson={effectiveRawJson} />
    if (kind === 'HTTPRoute' && ns) return <HTTPRouteInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'GRPCRoute' && ns) return <GRPCRouteInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'ReferenceGrant' && ns) return <ReferenceGrantInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'BackendTLSPolicy' && ns) return <BackendTLSPolicyInfoComp name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'DeviceClass') return <DeviceClassInfoComp name={name} rawJson={effectiveRawJson} />
    if (kind === 'ResourceClaim' && ns) return <ResourceClaimInfoComp name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'ResourceClaimTemplate' && ns) return <ResourceClaimTemplateInfoComp name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'ResourceSlice') return <ResourceSliceInfoComp name={name} rawJson={effectiveRawJson} />
    if (kind === 'ServiceAccount' && ns) return <ServiceAccountInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'Role' && ns) return <RoleInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'RoleBinding' && ns) return <RoleBindingInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'ClusterRole') return <ClusterRoleInfo name={name} rawJson={effectiveRawJson} />
    if (kind === 'ClusterRoleBinding') return <ClusterRoleBindingInfo name={name} rawJson={effectiveRawJson} />
    if (kind === 'ConfigMap' && ns) return <ConfigMapInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'Secret' && ns) return <SecretInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'HorizontalPodAutoscaler' && ns) return <HPAInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'VerticalPodAutoscaler' && ns) return <VPAInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'PodDisruptionBudget' && ns) return <PDBInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'PriorityClass') return <PriorityClassInfo name={name} rawJson={effectiveRawJson} />
    if (kind === 'RuntimeClass') return <RuntimeClassInfo name={name} rawJson={effectiveRawJson} />
    if (kind === 'Lease' && ns) return <LeaseInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'ResourceQuota' && ns) return <ResourceQuotaInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'LimitRange' && ns) return <LimitRangeInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (kind === 'MutatingWebhookConfiguration') return <WebhookConfigInfo name={name} kind="MutatingWebhookConfiguration" rawJson={effectiveRawJson} />
    if (kind === 'ValidatingWebhookConfiguration') return <WebhookConfigInfo name={name} kind="ValidatingWebhookConfiguration" rawJson={effectiveRawJson} />
    if (kind === 'ValidatingAdmissionPolicy') return <AdmissionPolicyInfo name={name} kind="ValidatingAdmissionPolicy" />
    if (kind === 'MutatingAdmissionPolicy') return <AdmissionPolicyInfo name={name} kind="MutatingAdmissionPolicy" />
    if (kind === 'CustomResourceDefinition') return <CRDInfo name={name} rawJson={effectiveRawJson} />
    if (kind === 'CustomResourceInstance') return <CustomResourceInstanceInfo name={name} namespace={ns} rawJson={effectiveRawJson} />
    if (WORKLOAD_KINDS.has(kind)) return <WorkloadInfo name={name} namespace={ns} kind={kind} rawJson={effectiveRawJson} writesBlocked={argoBlocked} />
    if (NETWORK_KINDS.has(kind)) return <NetworkInfo name={name} namespace={ns} kind={kind} rawJson={effectiveRawJson} />
    if (CONFIG_STORAGE_KINDS.has(kind)) return <ConfigStorageInfo name={name} namespace={ns} kind={kind} rawJson={effectiveRawJson} />
    // the other views load what they show; this one shows only the object, so it waits for the object
    if (linkPending) return <LoadingSection size={24} />
    return <GenericInfo name={name} namespace={ns} kind={kind} apiVersion={target.apiVersion} rawJson={effectiveRawJson} />
  }

  const content = (
    <>
        <ResourceDetailHeader
          kind={kind}
          displayKind={displayKind}
          ns={ns}
          name={name}
          effectiveRawJson={effectiveRawJson}
          canGoBack={canGoBack}
          canDelete={canDelete && !argoBlocked && !unreadable && !linkPending}
          actions={workloadButtons.length > 0 && ns && !resolving && !argoBlocked && !unreadable && !linkPending
            ? <WorkloadActionButtons kind={kind} namespace={ns} name={name} actions={workloadButtons} />
            : undefined}
          argo={argo}
          tab={tab}
          tabs={shownTabs}
          titleRef={titleRef}
          labelId={labelId}
          onClose={handleClose}
          onPin={pin}
          frameActions={dockWindow?.actions}
          onGoBack={async () => {
            if (!(await confirmDiscardYaml())) return
            resetDrawerState()
            goBack()
          }}
          onTabChange={handleTabChange}
          onDeleteClick={() => {
            setDeleteError(null)
            setTypedName('')
            setDeleteFor(objectId)
            setDeleteDialogOpen(true)
          }}
          t={t}
        />

        {/* Content */}
        {/* the header already draws a line: a section or panel that comes first draws none */}
        <div ref={contentScrollRef} className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden [&>div>:first-child]:mt-0 [&>div>.border-t:first-child]:border-t-0 [&>div>.border-t:first-child]:pt-0 [&>div>:first-child>.border-t:first-child]:mt-0 [&>div>:first-child>.border-t:first-child]:border-t-0 [&>div>:first-child>.border-t:first-child]:pt-0">
          {tab === 'info' && (
            <DrawerObjectReadContext.Provider value={objectRead}>
            {/* keyed by the object: what a view holds (a value shown, a log or shell window, a page of a list) starts over for the next one */}
            <div className="p-5 space-y-6 text-sm" key={objectId}>
              {unreadable ? (
                isClusterGone(rawJsonError) ? <DescribeFailure error={rawJsonError} /> : <ObjectUnreadable kind={displayKind} name={name} namespace={ns} notFound={loadStatus === 404} />
              ) : renderInfoContent()}
              {!unreadable && !resolving && !linkPending && violationsAfterInfo(kind, ns) && <PolicyViolations kind={displayKind} namespace={ns ?? ''} name={name} apiVersion={violationsApiVersion(kind, target?.rawJson)} />}
            </div>
            </DrawerObjectReadContext.Provider>
          )}

          {tab === 'yaml' && (
            <div className="h-full">
              <YamlEditor
                key={objectId}
                value={kind === 'Secret' && canEditYaml && yamlData?.yaml ? decodeSecretYaml(yamlData.yaml) : yamlData?.yaml || ''}
                canEdit={canEditYaml && !argoBlocked && !unreadable}
                isLoading={yamlLoading}
                isRefreshing={yamlFetching}
                error={yamlError ? `${t('common.yamlError', { defaultValue: 'Could not load the YAML.' })} ${failureText(yamlError)}` : null}
                onRefresh={() => setYamlRefreshNonce(prev => prev + 1)}
                onApply={canEditYaml && !argoBlocked && !unreadable ? handleApplyYamlGuarded : undefined}
                renderPreview={canEditYaml && !argoBlocked && !unreadable ? (p) => (
                  <YamlPreviewModal kind={kind} namespace={ns ?? null} name={name} text={p.text} opened={p.opened} applying={p.applying} load={handlePreviewYaml} onBack={p.onBack} onApply={p.onApply} />
                ) : undefined}
                onApplySuccess={() => {
                  invalidateAfterApply()
                  const { kept, unchanged } = appliedRef.current
                  setApplyToast({ of: objectId, type: 'success', message: unchanged
                    ? t('common.unchanged', { defaultValue: 'Unchanged: the object is already as this YAML says.' })
                    : kept > 0 ? t('secretInfo.appliedKeptMasked', { count: kept, defaultValue: 'Applied. Hidden values left as they were: {{count}}' }) : t('common.applied', { defaultValue: 'Applied' }) })
                }}
                onApplyError={(msg) => {
                  const reason = msg || t('common.applyError', { defaultValue: 'Could not apply. Check the content and apply again.' })
                  setApplyToast({ of: objectId, type: 'error', message: reason.includes(name) ? reason : `${displayKind} ${name}: ${reason}` })
                }}
                noticeKey={yamlNoticeKey}
                onDirtyChange={setIsYamlDirty}
                initialEdit={dockWindow?.draft()}
                onEditChange={keepEdit}
                showInlineApplied={false}
                toast={applyToast?.of === objectId ? applyToast : null}
                note={kind === 'Secret' && canEditYaml && !argoBlocked && !unreadable && !hasPermission('resource.secret.reveal') ? t('secretInfo.yamlMaskedNote', { defaultValue: 'A value shown as *** stays as it is when you save, as long as its line is there. To change one, write the new value over it. To remove one, delete its line.' }) : kind === 'ConfigMap' && yamlData && 'hidden_keys' in yamlData && !unreadable ? t('configMapInfo.hiddenNote') : undefined}
                labels={{
                  title: `${displayKind}: ${name}`,
                  refresh: t('common.refresh', { defaultValue: 'Refresh' }),
                  copy: t('common.copy', { defaultValue: 'Copy' }),
                  edit: t('common.edit', { defaultValue: 'Edit' }),
                  apply: t('common.apply', { defaultValue: 'Apply' }),
                  applying: t('common.applying', { defaultValue: 'Applying…' }),
                  cancel: t('common.cancel', { defaultValue: 'Cancel' }),
                  loading: t('common.loading', { defaultValue: 'Loading…' }),
                  error: t('common.error', { defaultValue: 'Error' }),
                  readonly: t('common.readonly', { defaultValue: 'Read-only' }),
                  editHint: t('common.editHint', { defaultValue: 'Edit YAML' }),
                  applied: t('common.applied', { defaultValue: 'Applied' }),
                  refreshing: t('common.refreshing', { defaultValue: 'Refreshing…' }),
                }}
              />
            </div>
          )}

          {/* a module's tab: its content is a chunk of its own, fetched when the tab is first opened */}
          {tab !== 'info' && tab !== 'yaml' && (() => {
            const TabPanel = shownTabs.find((x) => x.id === tab)?.panel
            return TabPanel ? (
              <Suspense fallback={<LoadingSection size={24} />}>
                <div className="p-5" key={objectId}>
                  <TabPanel kind={kind} name={name} namespace={ns ?? undefined} cluster={currentCluster ?? ''} rawJson={target?.rawJson} />
                </div>
              </Suspense>
            ) : null
          })()}
        </div>
    </>
  )

  return (
    <>
      {dockWindow ? (
        // the Dock is under drawers and windows (z 1100): its menus are drawn just over it
        <LayerContext.Provider value={1100}>
          <div ref={panelRef} data-testid="dock-detail" data-detail-scope="" className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
            {content}
          </div>
        </LayerContext.Provider>
      ) : (
        <>
          <div
            className="fixed inset-0 bg-bg-overlay-muted"
            style={{ zIndex }}
            onClick={() => {
              // 위에 중첩된 모달이 떠 있으면 backdrop 클릭은 그 모달이 먹어야 한다.
              if (!isTopModal()) return
              handleClose()
            }}
          />
          <LayerContext.Provider value={zIndex + 1}>
          <PanelFrame
            place="side"
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${labelId}-kind ${labelId}-title`}
            data-testid="resource-drawer"
            data-detail-scope=""
            className="border-l overflow-hidden flex flex-col chat-scroll-surface"
            style={{ zIndex: zIndex + 1 }}
          >
            {content}
          </PanelFrame>
          </LayerContext.Provider>
        </>
      )}

      {/* as the shared confirm window: it opens on Cancel (Close when the delete is refused) and its message describes it */}
      {deleteDialogOpen && (
        <Dialog
          alert
          size="sm"
          title={t('common.deleteKind', { kind: displayKind, defaultValue: 'Delete {{kind}}' })}
          subtitle={<CurrentClusterMark />}
          onClose={() => setDeleteDialogOpen(false)}
          busy={deletePending}
          testId="delete-dialog"
          describedBy={deleteMessageId}
          footer={system.blocked ? (
            <ActionButton size="small" className="hit-area-40" onClick={() => setDeleteDialogOpen(false)} data-initial-focus="">
              {t('common.close', { defaultValue: 'Close' })}
            </ActionButton>
          ) : (
            <>
              <ActionButton size="small" className="hit-area-40" onClick={() => setDeleteDialogOpen(false)} disabled={deletePending} data-initial-focus="">
                {t('common.cancel', { defaultValue: 'Cancel' })}
              </ActionButton>
              <ActionButton
                size="small"
                variant="criticalSolid"
                progressWords loading={deletePending}
                data-testid="delete-dialog-confirm"
                onClick={() => deleteObject(podMode, podCreated)}
                disabled={deletePending || systemMetaPending || podShut || (kind === 'Pod' && podSeen === 'reading') || (typeName && typedName !== name)}
              >
                {deletePending
                  ? t('common.deleting', { defaultValue: 'Deleting…' })
                  : podMode === 'evict' ? t('podDelete.modeEvict', { defaultValue: 'Evict' })
                    : podMode === 'force' ? t('podDelete.modeForce', { defaultValue: 'Force delete' })
                      : t('common.delete', { defaultValue: 'Delete' })}
              </ActionButton>
            </>
          )}
        >
          {system.blocked ? (
            <p id={deleteMessageId} className="text-sm text-fg-neutral [overflow-wrap:anywhere]" data-testid="delete-refused">
              {t('common.deleteRefused', { kind: displayKind, name, defaultValue: 'Kubernetes does not allow deleting {{kind}} "{{name}}".' })}
            </p>
          ) : (
            <>
              <p id={deleteMessageId} className="text-sm text-fg-neutral [overflow-wrap:anywhere]">
                {ns
                  // `ns` is i18next's namespace option, so the value goes in as `namespace`
                  ? t('common.deleteKindConfirmNs', { kind: displayKind, name, namespace: ns, defaultValue: 'Delete {{kind}} "{{name}}" in "{{namespace}}"?' })
                  : t('common.deleteKindConfirm', { kind: displayKind, name, defaultValue: 'Delete {{kind}} "{{name}}"?' })}
              </p>
              {argoManaged && !argoBlocked && (
                <Callout tone="warning" className="mt-3">{argoWarnText}</Callout>
              )}
              {kind === 'Pod' && ns && (
                <PodDeleteChoice
                  namespace={ns}
                  mode={podMode}
                  onMode={(mode) => setPodModeChosen({ of: objectId, mode })}
                  terminating={podTerminating}
                  graceOver={podGraceOver}
                  seen={podSeen}
                  ownerCheckFailed={podObject === undefined && !!rawJsonError}
                  noController={podObject ? hasNoController(podObject.metadata?.ownerReferences) : null}
                  evictRefusal={evictRefusal ?? null}
                  pdb={pdb ?? null}
                  onRetry={() => deleteObject('evict', podCreated)}
                  busy={deletePending}
                />
              )}
              {kind === 'Node' && (
                <WarningBox>{t('nodes.delete.warning', { defaultValue: 'Deleting a node can disrupt workloads scheduled on it.' })}</WarningBox>
              )}
              {kind === 'Namespace' && (
                <WarningBox>{t('namespaces.delete.warning', { defaultValue: '⚠ All resources (Pods, Services, Deployments, etc.) in this namespace will be permanently deleted.' })}</WarningBox>
              )}
              {typeName && (
                <>
                  {system.reasons.length > 0 && (
                    <WarningBox>
                      {[t('common.systemObject.title', { defaultValue: 'This is a system object.' }),
                        ...system.reasons.map((r) => `· ${t(`common.systemObject.${r}`, { defaultValue: SYSTEM_REASON_EN[r] })}`)].join('\n')}
                    </WarningBox>
                  )}
                  <TypeToConfirm expected={name} value={typedName} onChange={setTypedName} />
                </>
              )}
            </>
          )}
          {deleteError && <p className="mt-3 text-sm text-fg-critical [overflow-wrap:anywhere]">{deleteError}</p>}
        </Dialog>
      )}
    </>
  )
}
