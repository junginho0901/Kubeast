// A write that names no namespace: tool-server gives kubectl none that exists, so only cluster-wide objects can change.
// The approval card says so. A manifest is read as text; where it cannot be told, nothing is said.

const BY_NAME = new Set(['k8s_delete_resource', 'k8s_patch_resource', 'k8s_annotate_resource', 'k8s_remove_annotation',
  'k8s_label_resource', 'k8s_remove_label', 'k8s_scale', 'k8s_rollout'])
const BY_MANIFEST = new Set(['k8s_apply_manifest', 'k8s_create_resource'])

function documentHasNamespace(doc: string): boolean {
  const flow = /^metadata:[ \t]*\{([^\n]*)\}/m.exec(doc)
  if (flow) return /(^|[,{ ])["']?namespace["']?[ \t]*:/.test(flow[1])
  const block = /^metadata:[ \t]*\n((?:(?:[ \t]+[^\n]*)?(?:\n|$))*)/m.exec(doc)
  const indent = block && /^([ \t]+)\S/m.exec(block[1])
  return !!block && !!indent && new RegExp(`^${indent[1]}["']?namespace["']?[ \\t]*:[ \\t]*\\S`, 'm').test(block[1])
}

function manifestLacksNamespace(manifest: string): boolean {
  if (manifest.trimStart().startsWith('{')) {
    try {
      const doc = JSON.parse(manifest)
      return (Array.isArray(doc.items) ? doc.items : [doc]).some((d: any) => !d?.metadata?.namespace)
    } catch {
      return false
    }
  }
  if (/^kind:[ \t]*\w*List[ \t]*$/m.test(manifest)) return false
  return manifest.split(/^---.*$/m).filter((d) => /^kind:/m.test(d)).some((d) => !documentHasNamespace(d))
}

export function namesNoNamespace(tool: string, args: Record<string, unknown>): boolean {
  if (BY_NAME.has(tool)) return !String(args.namespace ?? '').trim()
  if (!BY_MANIFEST.has(tool)) return false
  const manifest = args.yaml_content ?? args.manifest ?? args.resource_manifest
  if (typeof manifest === 'string') return manifestLacksNamespace(manifest)
  return !!manifest && typeof manifest === 'object' && manifestLacksNamespace(JSON.stringify(manifest))
}
