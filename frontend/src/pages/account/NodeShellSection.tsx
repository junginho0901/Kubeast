import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { SquareTerminal } from '@/components/ui/icons'
import { usePermission } from '@/hooks/usePermission'
import { useClusterFeatures } from '@/hooks/usePrometheusQuery'
import { nodeShellOff } from '@/utils/features'
import { loadNodeShellSettings, saveNodeShellSettings, type NodeShellSettings } from '@/services/nodeShellSettings'
import { holdsOnAnyCluster } from '@/utils/permissions'
import { Callout } from '@/components/ui/Callout'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { SectionHead } from '@/components/ui/SectionHead'
import { Switch } from '@/components/ui/Switch'
import { TextField } from '@/components/ui/TextField'
import { Divider } from '@/components/ui/Divider'

// The Node Shell settings: this browser's own, so they sit with the other personal settings. Shown to whoever may open
// a node shell on any cluster, unless the install has the node shell off.
export default function NodeShellSection({ ready }: { ready: boolean }) {
  const { permissions } = usePermission()
  const off = nodeShellOff(useClusterFeatures().data)
  return !off && holdsOnAnyCluster(permissions, 'resource.node.shell') ? <NodeShellCard ready={ready} /> : null
}

function NodeShellCard({ ready }: { ready: boolean }) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string) => t(key, { defaultValue: fallback })
  const { hash } = useLocation()
  const card = useRef<HTMLDivElement>(null)

  const [enabled, setEnabled] = useState(() => loadNodeShellSettings().isEnabled)
  const [image, setImage] = useState(() => loadNodeShellSettings().linuxImage)
  // The namespace field is gone: the server always runs the shell pod in its own privileged namespace and ignored the
  // value. The stored setting keeps its default for older pages that still send it.
  const save = (change: Partial<NodeShellSettings>) => saveNodeShellSettings({ ...loadNodeShellSettings(), ...change })

  // the old Node Shell address lands here, once the section that holds the card shows
  useEffect(() => {
    if (ready && hash === '#node-shell') card.current?.scrollIntoView({ block: 'start' })
  }, [hash, ready])

  return (
    <Card id="node-shell" ref={card} data-testid="account-node-shell">
      <div className="flex items-center gap-3 mb-4">
        <Callout className="p-2">
          <SquareTerminal className="w-5 h-5 text-fg-neutral-muted" />
        </Callout>
        <SectionHead
          title={tr('account.nodeShell.title', 'Node Shell')}
          description={tr('account.nodeShell.subtitle', 'Debug shell settings for nodes. Kept in this browser.')}
        />
      </div>

      <div className="space-y-4">
        <Divider className="mb-4" />
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-fg-neutral">
              {tr('account.nodeShell.enable', 'Enable Node Shell')}
            </div>
            <div className="text-xs text-fg-neutral-muted">
              {tr('account.nodeShell.enableHint', 'Show debug shell action in node details.')}
            </div>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={(next) => {
              setEnabled(next)
              save({ isEnabled: next })
            }}
            aria-label={tr('account.nodeShell.enable', 'Enable Node Shell')}
            data-testid="node-shell-enabled"
          />
        </div>

        <Field
          label={tr('account.nodeShell.image', 'Linux image')}
          hint={tr(
            'account.nodeShell.imageHint',
            'Must be on the server allow list (Helm nodeShell.images / NODE_SHELL_IMAGES); the shell pod always runs in the dedicated privileged namespace.',
          )}
        >
          {(ids) => (
            <TextField
              {...ids}
              value={image}
              onChange={(e) => {
                setImage(e.target.value)
                save({ linuxImage: e.target.value.trim() })
              }}
              placeholder={tr('account.nodeShell.imagePlaceholder', 'Server default (first image on the allow list)')}
              className="w-full"
            />
          )}
        </Field>
      </div>
    </Card>
  )
}
