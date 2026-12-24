// The GitOps screens' lists (/gitops/argocd, /gitops/flux, /gitops/rollouts): a summary of each object, never its status.

import { client } from './client'

export type GitopsToolId = 'argocd' | 'flux' | 'rollouts'
export type GitopsStage = 'ok' | 'warning' | 'critical' | 'unknown'

// One kind's read: served false is a cluster without that CRD, forbidden a kind the cluster refused to the caller everywhere
// it was asked, forbidden_namespaces the namespaces of a limited grant that refused it, error any other failure.
export interface GitopsKind {
  kind: string
  crd: string
  group?: string
  version?: string
  plural?: string
  served: boolean
  forbidden?: boolean
  forbidden_namespaces?: string[]
  error?: string
  // the list was cut before this kind was read: its count is unknown, not 0
  not_read?: boolean
  count: number
}

export interface GitopsSource {
  repo?: string
  path?: string
  chart?: string
  target_revision?: string
}

// The summary of one object: the fields of every tool are optional, as a CRD of another version may lack them.
export interface GitopsItem {
  name: string
  namespace?: string
  kind?: string
  group: string
  version: string
  plural: string
  stage: GitopsStage
  created_at?: string
  // Argo CD
  project?: string
  sync?: { status: string; revision?: string }
  sync_stage?: GitopsStage
  health?: { status: string; message?: string }
  health_stage?: GitopsStage
  operation?: { phase?: string; message?: string; finished_at?: string; stage?: GitopsStage }
  source?: GitopsSource | string
  sources?: GitopsSource[]
  destination?: { server?: string; name?: string; namespace?: string }
  // Flux
  ready?: { status: string; reason?: string; message?: string } | number
  suspended?: boolean
  revision?: string
  // Rollouts
  strategy?: string
  phase?: string
  step?: string
  weight?: number
  desired?: number
  image?: string
  message?: string
}

export interface GitopsList {
  tool: GitopsToolId
  kinds: GitopsKind[]
  items: GitopsItem[]
  // a grant limited to namespaces: the namespaces the list was read in, and nothing outside them was asked
  read_namespaces?: string[]
  total: number
  truncated: boolean
}

export const gitopsApi = {
  getGitopsList: async (tool: GitopsToolId): Promise<GitopsList> => {
    const { data } = await client.get(`/cluster/gitops/${tool}`)
    return data
  },
}
