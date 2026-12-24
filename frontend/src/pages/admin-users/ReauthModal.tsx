// 권한 변경 후 재로그인 안내 모달. AdminUsers.tsx 에서 추출 (Phase 3.4.c).
//
// 사용자가 자신의 role 을 admin → 다른 권한 으로 바꾸면 즉시 로그아웃 + 로그인
// 페이지 redirect. 부모는 open 여부만 관리.

import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { logoutSession } from '@/services/auth'
import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'

interface Props {
  open: boolean
  tr: (key: string, fallback: string) => string
}

export function ReauthModal({ open, tr }: Props) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  if (!open) return null
  return (
    // alert: a question to answer — no X, and a press outside does nothing
    <Dialog
      alert
      size="sm"
      title={tr('adminUsers.reauth.title', 'Role updated')}
      onClose={() => {}}
      describedBy="reauth-message"
      footer={
        <ActionButton
          size="small"
          variant="brandSolid"
          autoFocus
          onClick={() => {
            // The role change already ended every token of the account: the cookie goes, nothing is left to end.
            void logoutSession({ asked: false })
            queryClient.clear()
            navigate('/login', { replace: true })
          }}
        >
          {tr('adminUsers.reauth.confirm', 'Sign in again')}
        </ActionButton>
      }
    >
      <p id="reauth-message" className="text-sm text-fg-neutral-muted">
        {tr('adminUsers.reauth.subtitle', 'For security, sign in again. You will be taken to the login page.')}
      </p>
    </Dialog>
  )
}
