// ResourceDetailDrawer 의 Header (제목 / 닫기 / 뒤로가기 / Helm 배지) +
// Tabs (Info/YAML + Delete 버튼). ResourceDetailDrawer.tsx 에서 추출
// (Phase 3.3.d).
//
// props 가 많은 이유: tab 상태 / 삭제 버튼 콜백 / 닫기·뒤로가기 lifecycle
// 이 모두 부모 (drawer) 가 관리하기 때문. 구조만 분리하는 thin presentational.

import type { ReactNode, RefObject } from 'react'
import type { TFunction } from 'i18next'
import { ArrowLeft, X, Trash2 } from '@/components/ui/icons'
import { kindIconComponent } from '@/components/kindIcons'
import type { DrawerTab } from '@/modules/contract'
import { TabId } from './utils'
import { HelmReleaseBadge } from './HelmReleaseBadge'
import { ArgoBadge } from './ArgoBadge'
import type { ArgoManaged } from './gitops'
import { ActionButton } from '@/components/ui/ActionButton'
import { IconButton } from '@/components/ui/IconButton'
import { Tabs } from '@/components/ui/Tabs'

interface Props {
  kind: string
  displayKind: string
  argo?: { managed: ArgoManaged | null; url: string | null; blocked: boolean }
  ns: string | null | undefined
  name: string
  effectiveRawJson: any
  canGoBack: boolean
  canDelete: boolean
  // buttons of the object's own beside Delete (a workload's restart, scale and set image)
  actions?: ReactNode
  tab: TabId
  // the tabs of the row, in their order (modules/registry drawerTabs)
  tabs: readonly DrawerTab[]
  // the title takes the focus as the drawer opens (drawerFocus)
  titleRef?: RefObject<HTMLHeadingElement | null>
  // the kind (`<labelId>-kind`) and the title (`<labelId>-title`) name the drawer's dialog
  labelId?: string
  onClose: () => void
  onGoBack: () => void
  onTabChange: (tab: TabId) => void
  onDeleteClick: () => void
  // opens this object in a Dock window; none where it cannot be
  onPin?: () => void
  // a Dock window's own buttons, before Close
  frameActions?: ReactNode
  t: TFunction
}

export function ResourceDetailHeader({
  kind,
  displayKind,
  argo,
  ns,
  name,
  effectiveRawJson,
  canGoBack,
  canDelete,
  actions,
  tab,
  tabs,
  titleRef,
  labelId,
  onClose,
  onGoBack,
  onTabChange,
  onDeleteClick,
  onPin,
  frameActions,
  t,
}: Props) {
  const KindIcon = kindIconComponent(kind)
  const deleteButton = (
    <ActionButton
      size="xsmall"
      variant="criticalWeak"
      onClick={onDeleteClick}
      prefixIcon={<Trash2 className="w-3.5 h-3.5" />}
    >
      {t('common.deleteKind', { kind: displayKind, defaultValue: 'Delete {{kind}}' })}
    </ActionButton>
  )
  return (
    <>
      {/* Header */}
      <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-stroke-neutral-muted shrink-0">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <KindIcon className="w-4 h-4 text-fg-neutral-muted shrink-0" aria-hidden />
            <span id={labelId && `${labelId}-kind`} className="text-xs text-fg-neutral-muted font-medium">{displayKind}</span>
            {ns && <span className="text-xs text-fg-neutral-subtle break-all">{ns}</span>}
          </div>
          <h2
            ref={titleRef}
            id={labelId && `${labelId}-title`}
            tabIndex={-1}
            className="text-section-title text-fg-neutral truncate rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stroke-focus-ring"
            title={name}
          >
            {name}
          </h2>
          <HelmReleaseBadge rawJson={effectiveRawJson} />
          {argo && <ArgoBadge argo={argo.managed} url={argo.url} blocked={argo.blocked} />}
        </div>
        <div className="flex items-center gap-5 shrink-0">
          {canGoBack && (
            <IconButton
              size="tiny"
              hitArea
              onClick={onGoBack}
              aria-label={t('common.back', { defaultValue: 'Back' })}
              title={t('common.back', { defaultValue: 'Back' })}
              icon={<ArrowLeft className="w-4 h-4" />}
            />
          )}
          {onPin && (
            <ActionButton size="xsmall" onClick={onPin} data-testid="detail-pin" aria-label={t('dock.pin', { defaultValue: 'Pin to Dock' })}>
              {t('dock.pin', { defaultValue: 'Pin to Dock' })}
            </ActionButton>
          )}
          {frameActions}
          <IconButton size="tiny" hitArea onClick={onClose} aria-label={t('common.close', { defaultValue: 'Close' })} icon={<X className="w-4 h-4" />} />
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between px-5 py-2 border-b border-stroke-neutral-muted text-xs shrink-0 gap-2">
        {/* as tall as the Delete button and the row's padding, so the row does not move while the cluster is asked or when it is hidden;
            the tabs take the row's padding and its line, so the chosen one's line sits on it and they draw none of their own */}
        <Tabs
          activation="manual"
          semantics="pressed"
          size="fill"
          aria-label={displayKind}
          className="min-h-12 -my-2 -mb-[calc(var(--spacing)*2+1px)] self-stretch items-stretch shadow-none"
          value={tab}
          onValueChange={onTabChange}
          tabs={tabs.map(({ id, label, defaultLabel, icon: Icon }) => ({
            value: id,
            label: label ? t(label, { defaultValue: defaultLabel }) : defaultLabel,
            icon: <Icon className="w-3.5 h-3.5" />,
          }))}
        />
        {/* a drawer without buttons of its own keeps Delete where it was */}
        {actions ? (
          <div className="flex flex-wrap items-center gap-2">
            {actions}
            {canDelete && deleteButton}
          </div>
        ) : canDelete && deleteButton}
      </div>
    </>
  )
}
