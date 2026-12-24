import type { StepAnswer } from './run'

// The route step's answer (k8s-service's route-check): the Services that reach the workload, the HTTPRoutes and Ingresses
// that send traffic to them, and what is wrong with that chain, each as a fixed code the screen has words for. The model
// is not asked: nothing here is written by anything but the server's code.

export interface RouteFinding {
  code: string
  severity: 'problem' | 'note'
  kind: string
  name: string
  detail: string
}

export interface RouteCheck {
  services: string[]
  httproutes: string[]
  ingresses: string[]
  findings: RouteFinding[]
  truncated: boolean
}

interface Wire {
  services?: string[]
  httproutes?: string[]
  ingresses?: string[]
  findings?: { code?: string; severity?: string; kind?: string; name?: string; detail?: string }[]
  reads?: number
  truncated?: boolean
}

export function routeAnswerOf(w: Wire): StepAnswer {
  const routes: RouteCheck = {
    services: w.services ?? [], httproutes: w.httproutes ?? [], ingresses: w.ingresses ?? [], truncated: !!w.truncated,
    findings: (w.findings ?? []).filter((f) => !!f.code).map((f) => ({
      code: f.code ?? '', severity: f.severity === 'problem' ? 'problem' : 'note', kind: f.kind ?? '', name: f.name ?? '', detail: f.detail ?? '',
    })),
  }
  return { say: '', noData: false, invalid: false, reads: w.reads ?? 0, notes: [], modelCalls: 0, rows: [], routes }
}
