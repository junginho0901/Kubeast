// The three GitOps screens (/gitops/argocd, /gitops/flux, /gitops/rollouts) are one page, which names its tool from the address.
export const GITOPS_TOOLS = [
  { id: 'argocd', title: 'nav.argocd', defaultTitle: 'Argo CD' },
  { id: 'flux', title: 'nav.flux', defaultTitle: 'Flux' },
  { id: 'rollouts', title: 'nav.rollouts', defaultTitle: 'Rollouts' },
] as const

export function gitopsToolOf(pathname: string): (typeof GITOPS_TOOLS)[number] {
  return GITOPS_TOOLS.find((tool) => pathname.replace(/\/+$/, '').endsWith('/gitops/' + tool.id)) ?? GITOPS_TOOLS[0]
}
