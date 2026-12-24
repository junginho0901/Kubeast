import { useState, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Settings } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Field } from '@/components/ui/Field'
import Popover from '@/components/ui/Popover'
import Select from '@/components/ui/Select'
import { QuantityPicker } from '@/components/ui/QuantityPicker'

interface Props {
  maxItemsPerResource: number
  setMaxItemsPerResource: (n: number) => void
  refetchIntervalMs: number
  setRefetchIntervalMs: (n: number) => void
}

export default function SearchSettings({
  maxItemsPerResource,
  setMaxItemsPerResource,
  refetchIntervalMs,
  setRefetchIntervalMs,
}: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [maxDraft, setMaxDraft] = useState(String(maxItemsPerResource))
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [refetchDraft, setRefetchDraft] = useState(refetchIntervalMs)

  const save = () => {
    setMaxItemsPerResource(Math.min(10000, Math.max(1, parseInt(maxDraft) || 10000)))
    setRefetchIntervalMs(refetchDraft)
    setOpen(false)
  }

  return (
    <div className="relative">
      <ActionButton
        ref={buttonRef}
        size="small"
        onClick={() => {
          // opened again: the box shows what is in use, not what was typed and left
          if (!open) setMaxDraft(String(maxItemsPerResource))
          setOpen(!open)
        }}
        aria-expanded={open}
        prefixIcon={<Settings className="w-4 h-4" />}
      >
        {t('advancedSearch.settings', 'Settings')}
      </ActionButton>

      {/* overflow visible: the refresh list opens past the box */}
      <Popover
        open={open}
        anchorRef={buttonRef}
        onClose={() => setOpen(false)}
        aria-label={t('advancedSearch.settings', 'Settings')}
        className="w-72 max-w-[calc(100vw-2rem)] overflow-visible!"
      >
        <div className="space-y-4 px-5 py-3">
          <Field
            label={t('advancedSearch.maxItemsLabel', 'Max items per resource')}
            hint={t('advancedSearch.maxItemsHelp', 'The server stops each resource\'s list at this many objects (at most 10,000) and says when it did.')}
          >
            {(ids) => (
              <QuantityPicker
                {...ids}
                value={maxDraft}
                onChange={setMaxDraft}
                min={1}
                max={10000}
                className="w-full"
              />
            )}
          </Field>

          <Field label={t('advancedSearch.refetchLabel', 'Refetch interval')}>
            {(ids) => (
              <Select
                id={ids.id}
                testId="search-settings-refetch"
                value={String(refetchDraft)}
                onChange={(v) => setRefetchDraft(Number(v) || 0)}
                options={[
                  { value: '0', label: `Off (${t('advancedSearch.manual', 'Manual')})` },
                  { value: '30000', label: `30 ${t('advancedSearch.seconds', 'seconds')}` },
                  { value: '60000', label: `1 ${t('advancedSearch.minute', 'minute')}` },
                  { value: '300000', label: `5 ${t('advancedSearch.minutes', 'minutes')}` },
                ]}
              />
            )}
          </Field>

          <ActionButton variant="brandSolid" size="small" onClick={save} className="w-full">
            {t('advancedSearch.save', 'Save')}
          </ActionButton>
        </div>
      </Popover>
    </div>
  )
}
