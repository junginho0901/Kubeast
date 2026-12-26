// AI Chat 좌측 세션 사이드바 + 우클릭 컨텍스트 메뉴. AIChat.tsx 에서 추출
// (Phase 3.2.b).
//
// 세션 목록 (가상 스크롤) / 새 채팅 버튼 / 다중 선택 모드 / 편집·삭제 메뉴 /
// 우클릭 컨텍스트 메뉴 까지 포함. props 가 많은 이유는 메시지/스트리밍 state
// 가 부모에 있어 콜백 위임이 필요하기 때문 — 다음 PR (3.2.c) 의
// useChatSessions hook 추출로 sessions 관련 props 는 sidebar 자체 hook 호출로
// 흡수 예정.

import type { TFunction } from 'i18next'
import type { Session } from '@/services/api'
import { ActionFailure } from '@/components/ActionFailure'
import { ActionButton } from '@/components/ui/ActionButton'
import { Checkbox } from '@/components/ui/Checkbox'
import { IconButton } from '@/components/ui/IconButton'
import { ListItem } from '@/components/ui/ListItem'
import { LoadingSection } from '@/components/ui/LoadingSection'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { ResultSection } from '@/components/ui/ResultSection'
import { TextField } from '@/components/ui/TextField'
import { Plus, MessageSquare, Trash2, Edit2, Check, X } from '@/components/ui/icons'
import { NAME_MAX } from '@/utils/nameLimits'
import { isImeKey } from '@/utils/ime'
import { failureText } from '@/utils/failureText'
import ScrollFog from '@/components/ui/ScrollFog'

interface ContextMenuState {
  x: number
  y: number
  sessionId: string
}

interface Props {
  // session list
  sessionsList: Session[]
  sessionsLoading: boolean
  /** the list could not be read: said in place of "no chat history" */
  sessionsError?: unknown
  refetchSessions?: () => void
  sessionsHasNextPage: boolean
  sessionsFetchingNextPage: boolean
  fetchNextSessions: () => void
  sessionsScrollRef: React.RefObject<HTMLDivElement | null>
  sessionsScrollTop: number
  sessionsViewportHeight: number
  handleSessionsScroll: (e: React.UIEvent<HTMLDivElement>) => void

  // selection state
  selectedSessionId: string | null

  // mutations
  createSessionMutation: { isPending: boolean }

  // multi-select
  isMultiSelectMode: boolean
  selectedSessionIds: Set<string>
  handleToggleMultiSelect: () => void
  handleSelectAll: () => void
  handleDeselectAll: () => void
  handleDeleteSelected: () => void

  // edit
  editingSessionId: string | null
  editingTitle: string
  setEditingTitle: (v: string) => void
  handleEditSession: (s: Session, e?: React.MouseEvent) => void
  handleSaveEdit: (sessionId: string) => void
  handleCancelEdit: () => void

  // selection / delete
  handleSelectSession: (id: string) => void
  handleNewChat: () => void
  handleDeleteSession: (id: string, e: React.MouseEvent) => Promise<void> | void

  // context menu
  contextMenu: ContextMenuState | null
  handleContextMenu: (s: Session, e: React.MouseEvent) => void
  handleCloseContextMenu: () => void

  // a delete or rename the server refused, said above the list
  listFailure?: { error: unknown; action: 'delete' | 'change' } | null
  t: TFunction
}

export function SessionSidebar({
  sessionsList,
  sessionsLoading,
  sessionsError,
  refetchSessions,
  sessionsHasNextPage,
  sessionsFetchingNextPage,
  fetchNextSessions,
  sessionsScrollRef,
  sessionsScrollTop,
  sessionsViewportHeight,
  handleSessionsScroll,
  selectedSessionId,
  createSessionMutation,
  isMultiSelectMode,
  selectedSessionIds,
  handleToggleMultiSelect,
  handleSelectAll,
  handleDeselectAll,
  handleDeleteSelected,
  editingSessionId,
  editingTitle,
  setEditingTitle,
  handleEditSession,
  handleSaveEdit,
  handleCancelEdit,
  handleSelectSession,
  handleNewChat,
  handleDeleteSession,
  contextMenu,
  handleContextMenu,
  handleCloseContextMenu,
  listFailure = null,
  t,
}: Props) {
  // the list could not be read: said in place of "no chat history", or of "end of history" under the rows held
  const listFailed = (retry?: () => void) => sessionsError ? (
    <ResultSection size="small" className="py-4" tone="critical" title={t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(sessionsError) })} action={<ActionButton size="small" onClick={retry}>{t('common.retry', { defaultValue: 'Retry' })}</ActionButton>} data-testid="session-list-failed" />
  ) : null

  return (
    <>
      <div className="w-64 bg-bg-layer-default border-r border-stroke-neutral-muted flex flex-col">
        <div className={`px-4 py-2 border-b border-stroke-neutral-subtle space-y-2 flex flex-col justify-center transition-all motion-reduce:transition-none ${
          isMultiSelectMode ? 'h-[160px]' : 'h-[100px]'
        }`}>
          <ActionButton
            variant="brandSolid"
            onClick={handleNewChat}
            className="w-full shrink-0"
            loading={createSessionMutation.isPending}
            prefixIcon={<Plus className="h-4 w-4" />}
          >
            {t('aiChat.newChat')}
          </ActionButton>

          {/* 다중 선택 모드 토글 */}
          {sessionsList.length > 0 && (
            <ActionButton
              variant={isMultiSelectMode ? 'neutralWeak' : 'criticalWeak'}
              onClick={handleToggleMultiSelect}
              className="w-full shrink-0 justify-center"
              prefixIcon={isMultiSelectMode ? <X className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
            >
              {isMultiSelectMode ? t('aiChat.multiSelectCancel') : t('aiChat.multiSelectDelete')}
            </ActionButton>
          )}

          {/* 다중 선택 모드일 때 액션 버튼들 */}
          {isMultiSelectMode && (
            <div className="flex gap-2">
              <ActionButton size="xsmall" onClick={handleSelectAll} className="flex-1 justify-center">
                {t('aiChat.selectAll')}
              </ActionButton>
              <ActionButton size="xsmall" onClick={handleDeselectAll} className="flex-1 justify-center">
                {t('aiChat.deselectAll')}
              </ActionButton>
              <ActionButton size="xsmall" variant="criticalWeak" onClick={handleDeleteSelected} disabled={selectedSessionIds.size === 0} className="flex-1 justify-center">
                {t('aiChat.deleteWithCount', { count: selectedSessionIds.size })}
              </ActionButton>
            </div>
          )}
        </div>

        {listFailure && <ActionFailure error={listFailure.error} action={listFailure.action} testId="session-list-error" className="mx-3 mt-2 text-xs" />}
        <ScrollFog className="flex-1 p-2" ref={sessionsScrollRef} onScroll={handleSessionsScroll}>
          {sessionsLoading && sessionsList.length === 0 ? (
            <LoadingSection size={24} label={t('aiChat.loading')} className="py-4" />
          ) : sessionsList.length > 0 ? (
            (() => {
              // a card is 61 px high, its title and message count 12 px from its top and bottom, with 4 px between cards
              const cardHeight = 61
              const rowHeight = cardHeight + 4
              const totalRows = sessionsList.length + 1 // 마지막 행: 로딩/더보기
              const overscan = 12
              const startIndex = Math.max(0, Math.floor(sessionsScrollTop / rowHeight) - overscan)
              const endIndex = Math.min(
                totalRows,
                Math.ceil((sessionsScrollTop + sessionsViewportHeight) / rowHeight) + overscan,
              )
      
              const rows = []
              for (let index = startIndex; index < endIndex; index += 1) {
                const isLoadMoreRow = index === sessionsList.length
      
                if (isLoadMoreRow) {
                  rows.push(
                    <div
                      key="__load_more__"
                      // a failure takes the room its reason needs
                      style={{ position: 'absolute', top: index * rowHeight, left: 0, right: 0, height: sessionsError ? undefined : rowHeight }}
                      className="flex items-center justify-center text-fg-neutral-muted text-xs"
                    >
                      {sessionsHasNextPage && (!sessionsError || sessionsFetchingNextPage) ? (
                        <ActionButton
                          variant="ghost"
                          size="small"
                          className="h-full w-full"
                          onClick={() => {
                            if (!sessionsFetchingNextPage) void fetchNextSessions()
                          }}
                        >
                          {t(sessionsFetchingNextPage ? 'aiChat.loadMoreLoading' : 'aiChat.loadMore')}
                        </ActionButton>
                      ) : sessionsFetchingNextPage ? (
                        t('aiChat.loadMoreLoading')
                      ) : sessionsError ? (
                        // the rows drawn may be one a new question wrote over a list that was never read
                        listFailed(sessionsHasNextPage ? () => void fetchNextSessions() : refetchSessions)
                      ) : (
                        t('aiChat.endOfHistory')
                      )}
                    </div>,
                  )
                  continue
                }
      
                const session = sessionsList[index]
                if (!session) continue
                const isSelected = isMultiSelectMode ? selectedSessionIds.has(session.id) : selectedSessionId === session.id

                rows.push(
                  <div
                    key={session.id}
                    style={{ position: 'absolute', top: index * rowHeight, left: 0, right: 0, height: cardHeight }}
                    onContextMenu={(e) => handleContextMenu(session, e)}
                  >
                    {editingSessionId === session.id ? (
                      <div className="flex items-center gap-2 p-3 h-full">
                        <TextField
                          value={editingTitle}
                          maxLength={NAME_MAX}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          className="flex-1 min-w-0"
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !isImeKey(e)) handleSaveEdit(session.id)
                            if (e.key === 'Escape') handleCancelEdit()
                          }}
                        />
                        <IconButton onClick={() => handleSaveEdit(session.id)} className="shrink-0" aria-label={t('common.save')} icon={<Check className="h-4 w-4" />} />
                        <IconButton onClick={handleCancelEdit} className="shrink-0" aria-label={t('common.cancel')} icon={<X className="h-4 w-4" />} />
                      </div>
                    ) : (
                      <ListItem
                        className={`h-full py-[0.75rem] ${isMultiSelectMode ? 'pl-9' : ''}`}
                        align="top"
                        selected={isSelected}
                        onPress={() => handleSelectSession(session.id)}
                        prefix={<MessageSquare className="mt-0.5 h-4 w-4" />}
                        detail={t('aiChat.messageCount', { count: session.message_count })}
                      >
                        <span className="block truncate font-medium" title={session.title}>
                          {session.title}
                        </span>
                      </ListItem>
                    )}

                    {/* 다중 선택 모드일 때 체크박스 표시 — beside the row's button, not in it */}
                    {isMultiSelectMode && (
                      <span className="absolute left-2 top-1/2 -translate-y-1/2 flex">
                        <Checkbox
                          checked={selectedSessionIds.has(session.id)}
                          onCheckedChange={() => handleSelectSession(session.id)}
                          aria-label={session.title}
                        />
                      </span>
                    )}
                  </div>,
                )
              }
      
              return (
                <div style={{ position: 'relative', height: totalRows * rowHeight }}>
                  {rows}
                </div>
              )
            })()
          ) : sessionsError ? (
            listFailed(refetchSessions)
          ) : (
            <ResultSection size="small" className="py-4" title={t('aiChat.noSessions')} />
          )}
        </ScrollFog>
      </div>

      {/* 우클릭 컨텍스트 메뉴 */}
      {contextMenu && (() => {
        const session = sessionsList.find(s => s.id === contextMenu.sessionId)
        if (!session) return null
        return (
          <Menu aria-label={session.title} at={{ x: contextMenu.x, y: contextMenu.y }} onClose={handleCloseContextMenu} className="min-w-[120px]">
            <MenuItem icon={<Edit2 className="h-4 w-4" />} onSelect={() => handleEditSession(session)}>
              {t('aiChat.rename')}
            </MenuItem>
            <MenuItem
              tone="critical"
              icon={<Trash2 className="h-4 w-4" />}
              onSelect={() => void handleDeleteSession(contextMenu.sessionId, { stopPropagation: () => {} } as React.MouseEvent)}
            >
              {t('aiChat.delete')}
            </MenuItem>
          </Menu>
        )
      })()}
    </>
  )
}
