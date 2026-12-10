// The field description a screen shows: Kubernetes' own text for a built-in kind, else, for a custom resource, the text of
// its CustomResourceDefinition read as the user. Neither answering gives null and no help is drawn.

import { api } from '@/services/api'
import { cachedCrdSource, describeCrdField } from './crd'
import { defaultSource, describeField, type FieldDoc } from './resolve'

const crdSource = cachedCrdSource(
  () => api.getCRDs(false),
  (name) => api.getResourceJson('customresourcedefinitions', name),
)

export async function lookupFieldDoc(apiVersion: string, kind: string, path: string[], crd?: string): Promise<FieldDoc | null> {
  if (!crd) {
    const builtIn = await describeField(defaultSource(), apiVersion, kind, path)
    if (builtIn) return builtIn
  }
  return describeCrdField(crdSource, apiVersion, kind, path, crd)
}
