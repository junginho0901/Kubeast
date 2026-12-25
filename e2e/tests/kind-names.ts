// The kind clusters a run works on. E2E_KIND_CLUSTER names the run's own install (default kubeast) and the other dev
// clusters take their names from it, so a run on a cluster of its own reaches none of the dev ones.
export const KIND = process.env.E2E_KIND_CLUSTER || 'kubeast'

// A dev cluster's kind name in this run: kubeast -> KIND, kubeast-b -> KIND-b, test2 -> KIND-test2. Every `kind` command,
// kubectl context and node container name goes through it. With the default, and for any other name, it is the name as given.
export function runKind(name: string): string {
  if (KIND === 'kubeast' || name === KIND || name.startsWith(`${KIND}-`)) return name
  if (name === 'test2') return `${KIND}-test2`
  return name === 'kubeast' || name.startsWith('kubeast-') ? KIND + name.slice('kubeast'.length) : name
}
