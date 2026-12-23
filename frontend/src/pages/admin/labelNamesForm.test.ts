import { describe, expect, it } from 'vitest'
import { canUseNames, suggestLines } from './clusterCheckView'
import { clearSignal, formOf, groupOf, labelNamesPatch, labelProblems, type LabelNamesForm } from './labelNamesForm'

// The form of Edit cluster's Label names and what the Connection check suggests, as plain values: what is sent (only what
// changed, null to clear, nothing for an empty field), and the grammar hints the person sees before the server decides.

const blank = (): LabelNamesForm => formOf(undefined)
const withLogs = (over: Partial<LabelNamesForm['logs']>): LabelNamesForm => ({ ...blank(), logs: { ...blank().logs, ...over } })

describe('what Edit cluster sends for Label names', () => {
  it('sends nothing when nothing was typed', () => {
    expect(labelNamesPatch(undefined, blank(), 'loki')).toBeUndefined()
  })

  it('does not send an empty field, a blank one or the kind alone', () => {
    expect(labelNamesPatch(undefined, withLogs({ namespace: '   ' }), 'loki')).toBeUndefined()
    expect(labelNamesPatch(undefined, withLogs({ kind: 'victorialogs' }), 'loki')).toBeUndefined()
  })

  it('sends the names typed, trimmed, with the kind picked or else the deployment\'s', () => {
    expect(labelNamesPatch(undefined, withLogs({ namespace: ' namespace ' }), 'loki')).toEqual({ logs: { kind: 'loki', namespace: 'namespace' } })
    expect(labelNamesPatch(undefined, withLogs({ namespace: 'ns' }), 'victorialogs')).toEqual({ logs: { kind: 'victorialogs', namespace: 'ns' } })
    expect(labelNamesPatch(undefined, withLogs({ kind: 'loki', namespace: 'ns' }), 'victorialogs')).toEqual({ logs: { kind: 'loki', namespace: 'ns' } })
  })

  it('sends the pod-in-metadata choice as a boolean and nothing for Install', () => {
    expect(labelNamesPatch(undefined, withLogs({ podInMetadata: 'on' }), 'loki')).toEqual({ logs: { kind: 'loki', pod_in_metadata: true } })
    expect(labelNamesPatch(undefined, withLogs({ podInMetadata: 'off' }), 'loki')).toEqual({ logs: { kind: 'loki', pod_in_metadata: false } })
    expect(groupOf('logs', withLogs({ podInMetadata: 'install' }), 'loki')).toBeNull()
  })

  it('sends only the signals that changed, and a signal cleared as null', () => {
    const stored = { traces: { namespace: 'k8s_ns' }, metrics: { cluster: 'k8s_cluster_name' } }
    expect(labelNamesPatch(stored, formOf(stored), 'loki')).toBeUndefined()
    expect(labelNamesPatch(stored, clearSignal(formOf(stored), 'traces'), 'loki')).toEqual({ traces: null })
    const edited = { ...formOf(stored), metrics: { cluster: 'cluster_name' } }
    expect(labelNamesPatch(stored, edited, 'loki')).toEqual({ metrics: { cluster: 'cluster_name' } })
  })

  it('reads a stored log group by its own kind, not by the deployment\'s', () => {
    const stored = { logs: { kind: 'victorialogs' as const, namespace: 'ns' } }
    expect(labelNamesPatch(stored, formOf(stored), 'loki')).toBeUndefined()
  })

  it('clears one signal and leaves the others as typed', () => {
    const form = { ...withLogs({ namespace: 'ns' }), metrics: { cluster: 'c' } }
    const cleared = clearSignal(form, 'logs')
    expect(cleared.logs).toEqual(blank().logs)
    expect(cleared.metrics).toEqual({ cluster: 'c' })
  })
})

describe('the grammar hints', () => {
  const problems = (form: LabelNamesForm, kind: 'loki' | 'victorialogs' = 'loki') => labelProblems(form, kind).map((p) => `${p.signal}.${p.field}:${p.reason}`)

  it('has none for empty fields and for names the stores take', () => {
    expect(problems(blank())).toEqual([])
    expect(problems(withLogs({ cluster: 'k8s_cluster_name', namespace: 'k8s_namespace_name', pod: 'k8s_pod_name', container: 'k8s_container_name' }))).toEqual([])
  })

  it.each(['ns"}', 'a,b', 'a=b', 'a b', '{x}', 'a~b', 'k8s.namespace.name'])('refuses %s as a Loki label name', (name) => {
    expect(problems(withLogs({ namespace: name }))).toEqual(['logs.namespace:chars'])
  })

  it('takes a dotted name for VictoriaLogs, by the kind picked first and the deployment\'s otherwise', () => {
    expect(problems(withLogs({ namespace: 'k8s.namespace.name' }), 'victorialogs')).toEqual([])
    expect(problems(withLogs({ kind: 'victorialogs', namespace: 'k8s.namespace.name' }), 'loki')).toEqual([])
    expect(problems(withLogs({ kind: 'loki', namespace: 'k8s.namespace.name' }), 'victorialogs')).toEqual(['logs.namespace:chars'])
  })

  it('refuses a name that starts with two underscores, and one past 100 characters', () => {
    expect(problems(withLogs({ cluster: '__name__' }))).toEqual(['logs.cluster:reserved'])
    expect(problems(withLogs({ cluster: '__x' }))).toEqual(['logs.cluster:reserved'])
    expect(problems(withLogs({ cluster: 'a'.repeat(101) }))).toEqual(['logs.cluster:long'])
    expect(problems(withLogs({ cluster: 'a'.repeat(100) }))).toEqual([])
  })

  it('refuses two fields of a group with one name, but not the service label', () => {
    expect(problems(withLogs({ namespace: 'x', pod: 'x' }))).toEqual(['logs.pod:same'])
    expect(problems(withLogs({ namespace: 'x', service: 'x' }))).toEqual([])
    const traces = { ...blank(), traces: { cluster: 'k8s.name', namespace: 'k8s.name' } }
    expect(problems(traces)).toEqual(['traces.namespace:same'])
  })

  it('takes a dot and a dash in a trace attribute, and not in a profile or a metric label', () => {
    expect(problems({ ...blank(), traces: { cluster: 'k8s.cluster-name', namespace: '' } })).toEqual([])
    expect(problems({ ...blank(), profiles: { cluster: 'k8s.cluster', namespace: '', service: '' } })).toEqual(['profiles.cluster:chars'])
    expect(problems({ ...blank(), metrics: { cluster: 'k8s-cluster' } })).toEqual(['metrics.cluster:chars'])
  })

  it('refuses a profile name that is the pod label', () => {
    expect(problems({ ...blank(), profiles: { cluster: 'pod', namespace: '', service: '' } })).toEqual(['profiles.cluster:pod'])
  })
})

describe('what Use for this cluster would save', () => {
  it('lists each name as field → name under its group, the kind beside Logs', () => {
    expect(suggestLines({ logs: { kind: 'loki', namespace: 'namespace', pod: 'pod' }, traces: { cluster: 'k8s.cluster.name' } })).toEqual([
      { signal: 'logs', title: 'Logs (Loki)', pairs: ['namespace → namespace', 'pod → pod'] },
      { signal: 'traces', title: 'Traces', pairs: ['cluster → k8s.cluster.name'] },
    ])
    expect(suggestLines({ logs: { kind: 'victorialogs', pod_in_metadata: false } })[0].pairs).toEqual(['pod in structured metadata → off'])
  })

  it('lists a null group as a clearing, and nothing for no suggestion', () => {
    expect(suggestLines({ logs: null })).toEqual([{ signal: 'logs', title: 'Logs', pairs: null }])
    expect(suggestLines(undefined)).toEqual([])
    expect(suggestLines({})).toEqual([])
  })

  it('leaves out what this screen cannot read', () => {
    expect(suggestLines({ weather: { cluster: 'x' }, logs: { kind: 'loki', mystery: 'x' } } as never)).toEqual([])
  })

  it('is offered to those who may edit clusters, for a row that carries one', () => {
    const row = { suggest: { logs: null } }
    expect(canUseNames((p) => p === 'admin.clusters.update', row)).toBe(true)
    expect(canUseNames((p) => p === 'admin.clusters.create', row)).toBe(false)
    expect(canUseNames(() => true, {})).toBe(false)
    // a part the window cannot show is a part it would send unseen
    expect(canUseNames(() => true, { suggest: { logs: { kind: 'loki', namespace: 'ns', mystery: 'x' } } as never })).toBe(false)
    expect(canUseNames(() => true, { suggest: { weather: null } as never })).toBe(false)
  })
})
