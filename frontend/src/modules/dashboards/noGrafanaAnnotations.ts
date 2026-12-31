import type { GrafanaAnnotationsState } from './useGrafanaAnnotations'

// Stands for useGrafanaAnnotations in the view page tests that do not look at annotation lines: a dashboard that keeps
// none. The same object on every call, as the hook holds its lists while nothing changes.
const state: GrafanaAnnotationsState = {
  marks: [], annotations: [], isOn: () => false, toggle: () => undefined, over: [], skipped: [], failed: [],
  cut: new Set(), wholeRange: new Set(), outOfScope: new Map(), undrawable: new Set(),
}

export const useGrafanaAnnotations = () => state
