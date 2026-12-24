import { useResourceDetail } from '@/components/ResourceDetailContext'
import { detailTarget } from './crDetail'
import { LinkButton } from '@/components/ui/LinkButton'

interface ResourceLinkProps {
  kind: string
  name: string
  namespace?: string
  // the reference's apiVersion where it has one (ownerReferences, scaleTargetRef), so a Kind two groups serve opens
  // the right group's object
  apiVersion?: string
}

export function ResourceLink({ kind, name, namespace, apiVersion }: ResourceLinkProps) {
  const { open } = useResourceDetail()

  return (
    <LinkButton
      className="max-w-full break-all text-left"
      onClick={(e) => {
        e.stopPropagation()
        open(detailTarget(kind, name, namespace, apiVersion))
      }}
    >
      {name}
    </LinkButton>
  )
}
