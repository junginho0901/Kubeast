// What the "Service context" section writes and compares, apart from the component that draws it.

// what stands for each value in the copied annotations, in the order they are written
const PLACEHOLDERS = [
  ['owner', '<team>'],
  ['tier', '<0|1|2|3>'],
  ['lifecycle', '<experimental|production|deprecated>'],
  ['runbook', 'https://<host>/<path>'],
  ['slo', '<target>/<window>'],
] as const

export function annotationSnippet(keys: Record<string, string>): string {
  const lines = PLACEHOLDERS.filter(([field]) => keys[field]).map(([field, value]) => `    ${keys[field]}: "${value}"`)
  return lines.length ? ['metadata:', '  annotations:', ...lines].join('\n') : ''
}

// What an object holds under the names the server reads, and nothing else of it: the same text until one of those
// values changes, so an answer is asked again only then.
export function declaredValues(
  keys: Record<string, string> | undefined,
  annotations?: Record<string, string>,
  labels?: Record<string, string>,
): string {
  return JSON.stringify(Object.values(keys ?? {}).sort().map((name) => [annotations?.[name] ?? null, labels?.[name] ?? null]))
}
