import { useState, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Search, ChevronDown } from '@/components/ui/icons'
import { ActionButton } from '@/components/ui/ActionButton'
import { Badge } from '@/components/ui/Badge'
import { Checkbox } from '@/components/ui/Checkbox'
import Popover from '@/components/ui/Popover'
import { SearchInput } from '@/components/ui/SearchInput'
import { NON_LISTABLE } from './nonListable'
import { withSearchTypes } from './apiResources'
import { Divider } from '@/components/ui/Divider'
import { ListHeader } from '@/components/ui/ListHeader'

export interface ResourceTypeOption {
  name: string
  kind: string
  group: string
  namespaced: boolean
  verbs?: string[]
}

const BUILTIN_RESOURCES: ResourceTypeOption[] = [
  { name: 'pods', kind: 'Pod', group: 'core', namespaced: true },
  { name: 'services', kind: 'Service', group: 'core', namespaced: true },
  { name: 'deployments', kind: 'Deployment', group: 'apps', namespaced: true },
  { name: 'replicasets', kind: 'ReplicaSet', group: 'apps', namespaced: true },
  { name: 'statefulsets', kind: 'StatefulSet', group: 'apps', namespaced: true },
  { name: 'daemonsets', kind: 'DaemonSet', group: 'apps', namespaced: true },
  { name: 'jobs', kind: 'Job', group: 'batch', namespaced: true },
  { name: 'cronjobs', kind: 'CronJob', group: 'batch', namespaced: true },
  { name: 'configmaps', kind: 'ConfigMap', group: 'core', namespaced: true },
  { name: 'secrets', kind: 'Secret', group: 'core', namespaced: true },
  { name: 'ingresses', kind: 'Ingress', group: 'networking.k8s.io', namespaced: true },
  { name: 'networkpolicies', kind: 'NetworkPolicy', group: 'networking.k8s.io', namespaced: true },
  { name: 'persistentvolumeclaims', kind: 'PersistentVolumeClaim', group: 'core', namespaced: true },
  { name: 'nodes', kind: 'Node', group: 'core', namespaced: false },
  { name: 'namespaces', kind: 'Namespace', group: 'core', namespaced: false },
  { name: 'persistentvolumes', kind: 'PersistentVolume', group: 'core', namespaced: false },
]

const GROUPS = ['core', 'apps', 'batch', 'networking.k8s.io']

interface Props {
  selected: Set<string>
  onChange: (selected: Set<string>) => void
  extraResources?: ResourceTypeOption[]
}

export default function ResourceTypePicker({ selected, onChange, extraResources }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const buttonRef = useRef<HTMLButtonElement>(null)

  const allResources = useMemo(() => {
    const extra = (extraResources ?? []).filter(r => !NON_LISTABLE.has(r.name) && (!r.verbs || r.verbs.includes('list')))
    return withSearchTypes([...BUILTIN_RESOURCES, ...extra])
  }, [extraResources])

  const filtered = useMemo(() => {
    if (!filter.trim()) return allResources
    const q = filter.toLowerCase()
    return allResources.filter(r =>
      r.kind.toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || r.group.toLowerCase().includes(q)
    )
  }, [allResources, filter])

  const grouped = useMemo(() => {
    const map = new Map<string, typeof filtered>()
    for (const r of filtered) {
      const g = r.group || 'core'
      if (!map.has(g)) map.set(g, [])
      map.get(g)!.push(r)
    }
    const sorted = [...map.entries()].sort((a, b) => {
      const ai = GROUPS.indexOf(a[0])
      const bi = GROUPS.indexOf(b[0])
      return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi)
    })
    return sorted
  }, [filtered])

  const toggle = (name: string) => {
    const next = new Set(selected)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    onChange(next)
  }

  const selectAll = () => onChange(new Set(filtered.map(r => r.type)))
  const clearAll = () => onChange(new Set())

  return (
    <div className="relative">
      <ActionButton
        ref={buttonRef}
        size="small"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        prefixIcon={<Search className="w-4 h-4" />}
        suffixIcon={<ChevronDown className={`w-4 h-4 text-fg-neutral-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />}
      >
        {t('advancedSearch.selectResources', 'Select resources')}
        {selected.size > 0 && <Badge tone="informative" className="ml-1">{selected.size}</Badge>}
      </ActionButton>

      <Popover
        open={open}
        anchorRef={buttonRef}
        onClose={() => setOpen(false)}
        aria-label={t('advancedSearch.selectResources', 'Select resources')}
        className="w-[22rem] max-w-[calc(100vw-2rem)]"
      >
        <div className="space-y-2 px-3 pb-2">
          <SearchInput
            size="small"
            aria-label={t('advancedSearch.filterResources', 'Filter resources…')}
            placeholder={t('advancedSearch.filterResources', 'Filter resources…')}
            value={filter}
            onValueChange={setFilter}
            className="w-full"
            autoFocus
          />
          <div className="flex gap-2">
            <ActionButton size="xsmall" onClick={selectAll} className="flex-1 justify-center">
              {t('advancedSearch.selectAll', 'Select all')}
            </ActionButton>
            <ActionButton size="xsmall" onClick={clearAll} className="flex-1 justify-center">
              {t('advancedSearch.clearAll', 'Clear all')}
            </ActionButton>
          </div>
        </div>
        <div className="space-y-1 px-2">
          <Divider tone="subtle" className="mb-2" />
          {grouped.map(([group, resources]) => (
            <div key={group}>
              <ListHeader as="h4" className="px-2 py-1.5 text-xs [overflow-wrap:anywhere]">
                {group}
              </ListHeader>
              {resources.map(r => (
                <Checkbox
                  key={r.type}
                  data-testid={`search-type-${r.type}`}
                  checked={selected.has(r.type)}
                  onCheckedChange={() => toggle(r.type)}
                  className={`w-full rounded-lg px-2 py-1.5 ${selected.has(r.type) ? 'bg-bg-neutral-weak/60' : ''}`}
                  label={
                    <span className="flex w-full items-center gap-2">
                      <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{r.kind}</span>
                      {!r.namespaced && <Badge className="ml-auto shrink-0">{t('advancedSearch.clusterScoped', 'cluster')}</Badge>}
                    </span>
                  }
                />
              ))}
            </div>
          ))}
        </div>
      </Popover>
    </div>
  )
}
