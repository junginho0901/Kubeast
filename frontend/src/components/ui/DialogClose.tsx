import { X } from '@/components/ui/icons'
import { useTranslation } from 'react-i18next'

// The close button of a window that draws its own frame (Dialog has its own). Put it last in the .dialog, give the
// title row `pr-10`: it shows at the top right, and stays there while a tall window scrolls, while the window still
// opens on the same control and Tabs through the others in the same order. The row has no height and no margin of its own:
// it sticks at the top of the window's content, and a negative margin would let it leave the window. The press area grows
// upwards only, so a short window gets no scroll from it.
export function DialogClose({ onClose, disabled }: { onClose: () => void; disabled?: boolean }) {
  const { t } = useTranslation()
  return (
    <span className="sticky bottom-full z-10 flex h-0 items-start justify-end">
      <span className="-mr-2 -mt-2 flex h-fit rounded-lg bg-(--ui-floating)">
        <button type="button" onClick={onClose} disabled={disabled} aria-label={t('common.close', { defaultValue: 'Close' })} className="btn-icon hit-area-40 after:top-auto! after:bottom-0! after:translate-y-0!">
          <X className="h-5 w-5" />
        </button>
      </span>
    </span>
  )
}
