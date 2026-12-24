// Pod 우클릭 컨텍스트 메뉴. ClusterView.tsx 에서 추출 (Phase 3.1.a).
//
// 부모는 좌표 + 대상 pod + Exec 노출 여부(useCanExecPod)만 넘기고, Exec / Delete 액션은 콜백으로
// 받는다. 상세 데이터 (PodDetail) 변환과 모달 state 토글은 부모 책임 — 이
// 컴포넌트는 메뉴 UI 와 클릭 라우팅만 담당.

import { Terminal, Trash2 } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'
import type { NodeBoxRow } from '@/services/api'
import { Menu, MenuItem } from '@/components/ui/Menu'

export interface PodContextMenuState {
  x: number
  y: number
  pod: NodeBoxRow
}

interface Props {
  menu: PodContextMenuState | null
  canExec: boolean
  onClose: () => void
  onExec: (pod: NodeBoxRow) => void
  onDelete: (pod: NodeBoxRow) => void
}

export function PodContextMenu({ menu, canExec, onClose, onExec, onDelete }: Props) {
  const { t } = useTranslation()
  if (!menu) return null
  return (
    <Menu aria-label={menu.pod.name} at={{ x: menu.x, y: menu.y }} onClose={onClose} className="min-w-[140px]">
      {canExec && (
        <MenuItem icon={<Terminal className="w-4 h-4" />} onSelect={() => onExec(menu.pod)}>
          Exec
        </MenuItem>
      )}
      <MenuItem tone="critical" icon={<Trash2 className="w-4 h-4" />} onSelect={() => onDelete(menu.pod)}>
        {t('common.delete', { defaultValue: 'Delete' })}
      </MenuItem>
    </Menu>
  )
}
