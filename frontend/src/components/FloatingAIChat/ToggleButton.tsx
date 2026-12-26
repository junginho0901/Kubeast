import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { MessageSquare } from '@/components/ui/icons'
import { FloatingButton } from '@/components/ui/FloatingButton'
import { chatShortcutNames, isMacPlatform } from '@/hooks/useChatShortcut'

interface ToggleButtonProps {
  onClick: () => void
  /** 페이드/스케일 인-아웃 애니메이션 제어 (FloatingAIChat 에서 관리) */
  visible: boolean
  /** 상세 드로어가 열려 있으면 드로어 왼쪽 바깥으로 */
  docked: boolean
  /** the chat gives the focus back here when it closes */
  buttonRef?: Ref<HTMLButtonElement>
  /** Temporary reading state; keyboard access and the panel's focus return remain available. */
  scrollHidden?: boolean
}

/**
 * 우하단 플로팅 토글 버튼. 클릭 시 ChatPanel 오픈.
 *
 * `visible=false` 시 페이드아웃 + 살짝 축소 → 부모가 unmount 처리.
 * 클릭 가능 영역도 같이 비활성화하여 hidden 중 클릭 사고를 방지.
 */
export function ToggleButton({ onClick, visible, docked, buttonRef, scrollHidden = false }: ToggleButtonProps) {
  const { t } = useTranslation()
  const shortcut = chatShortcutNames(isMacPlatform())
  return (
    <FloatingButton
      ref={buttonRef}
      tone="brand"
      onClick={onClick}
      tabIndex={visible ? 0 : -1}
      aria-hidden={!visible}
      aria-label={t('floatingChat.openAriaLabel', { defaultValue: 'Open AI Chat' })}
      aria-keyshortcuts={shortcut.aria}
      title={t('floatingChat.openTitle', { shortcut: shortcut.label, defaultValue: 'Open AI Chat ({{shortcut}})' })}
      icon={<MessageSquare className="h-5 w-5" />}
      data-testid="floating-chat-toggle"
      className={`fixed bottom-[calc(var(--spacing)*6+var(--app-dock-h,0px))] right-[calc(var(--spacing)*6+var(--app-split-w,0px))] z-1300 h-[3rem] w-[3rem] transition-all duration-200 ease-out motion-reduce:transition-none ${
        docked ? 'min-[1348px]:right-[756px]' : ''
      } ${
        visible
          ? scrollHidden
            ? 'opacity-0 scale-100 pointer-events-none focus:opacity-100 focus:pointer-events-auto'
            : 'opacity-100 scale-100 pointer-events-auto'
          : 'opacity-0 scale-90 pointer-events-none'
      }`}
    />
  )
}
