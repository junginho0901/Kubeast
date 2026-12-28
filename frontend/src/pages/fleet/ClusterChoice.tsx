import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Checkbox } from '@/components/ui/Checkbox'
import { FieldButton } from '@/components/ui/FieldButton'
import { PickerLine, PickerPanel } from '@/components/ui/PickerList'
import { useListPlace } from '@/components/ui/anchored'
import { useDismiss } from '@/hooks/useDismiss'

/** The clusters in the table: a box for each, at most `max` of them and never none. */
export function ClusterChoice({ clusters, chosen, max, onChange }: {
  clusters: Array<{ id: string; name: string }>
  chosen: string[]
  max: number
  onChange: (ids: string[]) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useDismiss(open, ref, setOpen)
  const placed = useListPlace(open, ref, list, false, clusters.length)
  return (
    <div className="relative w-56" ref={ref}>
      <FieldButton
        size="small"
        open={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="fleet-cluster-choice"
        value={t('fleet.resources.chosen', { defaultValue: '{{chosen}} of {{count}} clusters chosen', chosen: chosen.length, count: clusters.length })}
      />
      {open && (
        <PickerPanel ref={list} style={placed.maxHeight ? { maxHeight: placed.maxHeight } : undefined} className={`absolute ${placed.side === 'up' ? 'bottom-full mb-2' : 'top-full mt-2'} left-0 w-full z-100 max-h-[240px] overflow-y-auto`}>
          {clusters.map((c) => {
            const on = chosen.includes(c.id)
            const full = !on && chosen.length >= max
            return (
              <PickerLine key={c.id} title={full ? t('bulk.max', { defaultValue: 'Up to {{max}} at a time', max }) : undefined}>
                <Checkbox
                  checked={on}
                  disabled={full || (on && chosen.length === 1)}
                  onCheckedChange={() => onChange(on ? chosen.filter((id) => id !== c.id) : [...chosen, c.id])}
                  aria-label={c.name}
                  data-testid={`fleet-cluster-box-${c.id}`}
                />
                <span className="min-w-0 flex-1 break-all">{c.name}</span>
              </PickerLine>
            )
          })}
        </PickerPanel>
      )}
    </div>
  )
}
