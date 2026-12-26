import { useTranslation } from 'react-i18next'

import { routeFormOf, type RouteForm } from '@/components/alertEngine/notifyModel'
import { ActionButton } from '@/components/ui/ActionButton'
import { Checkbox } from '@/components/ui/Checkbox'
import { Field } from '@/components/ui/Field'
import Select from '@/components/ui/Select'
import { TextField, Textarea } from '@/components/ui/TextField'
import type { ContactPoint } from '@/services/api/alertEngine'

const MAX_DEPTH = 8

interface Props {
  route: RouteForm
  contacts: ContactPoint[]
  onChange: (route: RouteForm) => void
  onRemove?: () => void
  root?: boolean
  depth?: number
}

export default function RouteFields({ route, contacts, onChange, onRemove, root = false, depth = 1 }: Props) {
  const { t } = useTranslation()
  const set = (patch: Partial<RouteForm>) => onChange({ ...route, ...patch })
  const seconds = (key: 'groupWait' | 'groupInterval' | 'repeat') => (
    <Field label={t(`alertEngine.policy.${key}`)} className="w-48">
      {(ids) => <TextField {...ids} size="small" type="number" min={0} value={route[key]} onChange={(e) => set({ [key]: e.target.value })} />}
    </Field>
  )
  return (
    <div className="flex flex-col gap-3 text-sm" data-testid="engine-route">
      <div className="w-72">
        <Select
          size="small"
          label={root ? t('alertEngine.policy.rootContact') : t('alertEngine.policy.contact')}
          value={route.contactPoint}
          onChange={(contactPoint) => set({ contactPoint })}
          options={[{ value: '', label: root ? t('alertEngine.policy.pick') : t('alertEngine.policy.inherit') }, ...contacts.map((c) => ({ value: c.id, label: c.name }))]}
        />
      </div>
      {!root && (
        <>
          <Field label={t('alertEngine.policy.matchers')} hint={t('alertEngine.policy.matchersHint')}>
            {(ids) => <Textarea {...ids} size="small" mono rows={2} value={route.matchers} onChange={(e) => set({ matchers: e.target.value })} />}
          </Field>
          <Checkbox checked={route.keepOn} onCheckedChange={(keepOn) => set({ keepOn })} label={t('alertEngine.policy.keepOn')} />
        </>
      )}
      <div className="flex flex-wrap items-start gap-3">
        <Field label={t('alertEngine.policy.groupBy')} className="w-64">
          {(ids) => <TextField {...ids} size="small" mono value={route.groupBy} onChange={(e) => set({ groupBy: e.target.value })} />}
        </Field>
        {seconds('groupWait')}
        {seconds('groupInterval')}
        {seconds('repeat')}
      </div>
      {route.routes.map((child, i) => (
        <div key={child.key} className="border-l-2 border-stroke-neutral-muted pl-4">
          <RouteFields
            route={child}
            contacts={contacts}
            depth={depth + 1}
            onChange={(c) => set({ routes: route.routes.map((r, j) => (j === i ? c : r)) })}
            onRemove={() => set({ routes: route.routes.filter((_, j) => j !== i) })}
          />
        </div>
      ))}
      <div className="flex gap-2">
        {depth < MAX_DEPTH && <ActionButton size="xsmall" onClick={() => set({ routes: [...route.routes, routeFormOf()] })} data-testid="engine-route-add">{t('alertEngine.policy.addChild')}</ActionButton>}
        {onRemove && <ActionButton size="xsmall" onClick={onRemove}>{t('alertEngine.policy.remove')}</ActionButton>}
      </div>
    </div>
  )
}
