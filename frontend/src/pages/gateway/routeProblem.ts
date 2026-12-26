// The routes of a list the chat is told have a problem: not accepted, a reference unresolved, or some rules invalid.
export const routeHasProblem = (r: { accepted?: boolean; resolved_refs?: boolean; status?: string | null }) =>
  r.accepted === false || r.resolved_refs === false || r.status === 'PartiallyInvalid'
