import { execSync } from 'node:child_process'
import { runKind } from './kind-names'

// A spec that reads a kind cluster the run does not start is told from outside the product whether it is running:
// `kind get kubeconfig` gives nothing for a stopped one. The answer is kept per name.
const known: Record<string, boolean> = {}

export function kindUp(name: string): boolean {
  return (known[name] ??= (() => {
    try { return !!execSync(`kind get kubeconfig --name ${runKind(name)}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }) } catch { return false }
  })())
}

export const needsKind = (name: string): string => `needs the kind cluster ${runKind(name)} (kind get kubeconfig gave nothing)`
