import type { PathHop, PathLeg } from '@/services/api'

export type Tr = (key: string, fallback: string, opts?: Record<string, unknown>) => string

// The fixed words the server gives a hop (code) with the sentence each one is shown as.
const CODES: Record<string, string> = {
  forbidden: 'You cannot read this object.',
  outside_grant: 'This namespace is outside your grant.',
  ingress_class_not_found: 'The IngressClass {{class}} does not exist.',
  backend_kind_unsupported: 'A backend that is not a Service is not followed.',
  backend_action: 'This backend is an action set in the Ingress annotations (port use-annotation), not a Service, so it is not followed.',
  backend_port_missing: 'The backend names no port.',
  service_not_found: 'The Service does not exist.',
  service_port_missing: 'The Service has no port {{port}}.',
  external_name: 'ExternalName Service: it points to {{external_name}}, not to pods.',
  no_ready_endpoints: 'No ready endpoint for this port ({{ready}} ready, {{not_ready}} not ready).',
  endpoint_ports_unlisted: '{{unlisted}} ready address(es) are not listed for this port, so which port they serve is not known.',
  target_port_not_on_pod: 'None of the ready pods declares the {{protocol}} container port {{target_port}} that the Service names as its targetPort, so nothing serves this port.',
  backend_port_not_tcp: 'This Service port is {{protocol}}, but an Ingress or route backend is carried over TCP.',
  gateway_not_found: 'The Gateway does not exist.',
  gateway_not_accepted: 'The Gateway is not accepted: {{reason}}.',
  gateway_not_programmed: 'The Gateway is not programmed: {{reason}}.',
  listener_not_found: 'The Gateway has no listener {{section}}.',
  listener_protocol_mismatch: 'No HTTP or HTTPS listener takes this route.',
  route_not_allowed: 'The listener does not allow routes of this namespace or kind.',
  hostname_no_match: 'The route hostnames do not overlap the listener hostname {{listener_hostname}}.',
  route_not_accepted: 'The Gateway did not accept the route: {{reason}}.',
  listener_not_accepted: 'The Gateway did not accept listener {{listener}}: {{reason}}.',
  listener_not_programmed: 'Listener {{listener}} is not programmed: {{reason}}.',
  listener_not_resolvedrefs: 'Listener {{listener}} has unresolved references: {{reason}}.',
  listener_conflicted: 'Listener {{listener}} conflicts with another listener: {{reason}}.',
  listener_status_missing: 'The controller has not reported on listener {{listener}} yet.',
  listener_namespace_unreadable: 'The listener selects namespaces by label and you cannot read the labels of {{namespace}}.',
  route_status_missing: 'No controller has reported on this route yet.',
  route_no_parents: 'The route names no parent Gateway.',
  parent_kind_unsupported: 'A parent that is not a Gateway is not followed.',
  reference_not_permitted: 'No ReferenceGrant in this namespace lets routes of {{route_namespace}} reach it.',
  netpol_not_isolated: 'No policy isolates these pods: every sender is allowed.',
  netpol_isolated_name_sender: 'Isolated by {{policies}}. Name the sender (From) to decide.',
  netpol_isolated_some: 'Isolated by {{policies}}: {{isolated}} of the {{checked}} pods looked at ({{total}} ready). Name the sender (From) to decide.',
  netpol_other_policies: '{{kinds}} objects are there and are not evaluated, so this cannot be decided.',
  netpol_other_policies_unread: 'Policies of {{kinds}} could not be read, so this cannot be decided.',
  netpol_denied_other_policies: 'NetworkPolicy denies {{from}}, but {{kinds}} policies are not evaluated and may allow it.',
  netpol_pods_unchecked: 'Only some of the backend pods were looked at, so this cannot say every one is reached.',
  netpol_denied: 'NetworkPolicy denies {{from}} to reach this Service.',
  netpol_denied_some: 'NetworkPolicy denies {{from}} on some ports or pods.',
  netpol_unknown: 'NetworkPolicy cannot decide it from the objects (the network plugin does).',
  netpol_no_pods: 'No backend pod to check.',
  check_failed: 'The check could not be made: {{error}}.',
  check_failed_noreason: 'The check could not be made.',
  listener_not_found_unnamed: 'The Gateway has no listener that takes this route.',
}

const NOTES: Record<string, string> = {
  ingress_no_address: 'The Ingress has no address yet.',
  routes_unreadable: 'You cannot list {{kind}} objects, so routes of that kind are missing.',
  no_routes_attached: 'No route you can read is attached to this Gateway and sends traffic to a backend.',
  route_refs_unresolved: 'Route {{route}} reports unresolved references ({{reason}}); only the backends with a missing or refused reference stop.',
  routes_list_unfinished: 'The {{kind}} list could not be read to the end, so routes of that kind are missing.',
  routes_list_capped: 'More {{kind}} objects exist than were read; some routes may be missing.',
  listener_skipped: 'Gateway {{gateway}}: listener {{listener}} was skipped ({{reason}}); another listener takes the route.',
  listener_skipped_unreported: 'Gateway {{gateway}}: listener {{listener}} was skipped (the controller has not reported on it); another listener takes the route.',
  weight_zero: 'A backend of route {{route}} has weight 0 and gets no traffic: {{backend}}.',
}

export function hopText(h: PathHop, tr: Tr): string {
  if (!h.code) return h.params?.allowed_by ? tr('networkPath.code.allowed_by', 'Allowed by {{allowed_by}}.', h.params) : ''
  // the server names the reason in params.error on some paths only; without it the sentence must not show {{error}}
  // the same for a route that names no listener (no sectionName): the sentence must not leave the listener's name blank
  const code = h.code === 'check_failed' && !h.params?.error ? 'check_failed_noreason' : h.code === 'listener_not_found' && !h.params?.section ? 'listener_not_found_unnamed' : h.code
  return tr(`networkPath.code.${code}`, CODES[code] ?? code, h.params ?? {})
}

export function noteText(n: { code: string; params?: Record<string, string> }, tr: Tr): string {
  return tr(`networkPath.note.${n.code}`, NOTES[n.code] ?? n.code, n.params ?? {})
}

export function hopName(h: PathHop): string {
  return [h.namespace, h.name].filter(Boolean).join('/')
}

// What the page and the floating chat say of a leg in one line: where it stops, or that it reaches the pods.
export function legSummary(l: PathLeg): string {
  const h = l.first_issue >= 0 ? l.hops[l.first_issue] : undefined
  return `${l.match}: ${l.result}${h ? ` at ${h.kind} ${hopName(h)} (${h.status}${h.code ? ' ' + h.code : ''})` : ''}`
}

// What a press of Trace asks. n counts the presses: the query key holds it, so the same input asked again is a new key and
// is read again (TanStack Query does not read a key it already holds when only a new object with the same values is set).
export type Asked = { start: string; port: string; from: string; n: number }

export function nextAsked(prev: Asked | null, f: { kind: string; namespace: string; name: string; port: string; from: string }): Asked {
  return { start: `${f.kind}/${f.namespace.trim()}/${f.name.trim()}`, port: f.port.trim(), from: f.from.trim(), n: (prev?.n ?? 0) + 1 }
}
