// A write that names no namespace: tool-server gives kubectl none that exists, so only cluster-wide objects can change.
// The approval card says so. A manifest is read as text: one that holds a namespace anywhere can change what lives in it,
// so of that nothing is said.

const BY_NAME = new Set(['k8s_delete_resource', 'k8s_patch_resource', 'k8s_annotate_resource', 'k8s_remove_annotation',
  'k8s_label_resource', 'k8s_remove_label', 'k8s_scale', 'k8s_rollout'])
const BY_MANIFEST = new Set(['k8s_apply_manifest', 'k8s_create_resource'])

export function namesNoNamespace(tool: string, args: Record<string, unknown>): boolean {
  if (BY_NAME.has(tool)) return !String(args.namespace ?? '').trim()
  if (!BY_MANIFEST.has(tool)) return false
  const manifest = args.yaml_content ?? args.manifest ?? args.resource_manifest
  const text = typeof manifest === 'string' ? manifest : JSON.stringify(manifest ?? '')
  return /["']?\bkind["']?\s*:/.test(text) && !/\bnamespace["']?\s*:/.test(text)
}
