package auth

import (
	"fmt"
	"sort"
	"strings"
)

// PermissionMatrix maps a cluster ID to the permission keys granted in that
// cluster. The special key "*" applies to every cluster — it carries the
// caller's global (admin.*) permissions and, for a full superuser, the "*"
// wildcard. Per-cluster resource/menu/ai.tool permissions live under the
// concrete cluster id and ONLY there (deny-by-default — no cluster fallback,
// 00-COMMON §2-3).
type PermissionMatrix map[string][]string

// CompactPermissions is the "permissions" claim as auth-service writes it: each
// distinct list once. A cluster whose list equals one already written (cluster
// ids in sorted order) carries that cluster's id instead of the list, so one
// role granted on many clusters does not repeat its list per cluster — a Read
// list repeated on two clusters already passed the 4 KB a browser keeps in a
// cookie (RFC 6265 §6.1). ParsePermissions resolves the references.
func CompactPermissions(m PermissionMatrix) map[string]any {
	ids := make([]string, 0, len(m))
	for id := range m {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	owner := map[string]string{}
	out := make(map[string]any, len(m))
	for _, id := range ids {
		sorted := append([]string(nil), m[id]...)
		sort.Strings(sorted)
		// the count first: an empty list and a list of one empty key are not one list
		key := fmt.Sprintf("%d\x00%s", len(sorted), strings.Join(sorted, "\x00"))
		if first, ok := owner[key]; ok {
			out[id] = first
			continue
		}
		owner[key] = id
		out[id] = m[id]
	}
	return out
}

// ParsePermissions converts a raw JWT "permissions" claim into a matrix.
//
// Only the per-cluster map form is accepted. The legacy flat-array form (and a
// missing/!map claim) returns nil so the caller rejects the token with 401 and
// forces a one-time re-login after the format switch (00-COMMON §2-3). An empty
// map is a valid (deny-everything) matrix and is NOT rejected. A value that is a
// cluster id (CompactPermissions) takes that cluster's list; a reference to
// another reference or to a missing cluster is dropped.
func ParsePermissions(raw any) PermissionMatrix {
	m, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	out := make(PermissionMatrix, len(m))
	for cid, v := range m {
		list, ok := v.([]any)
		if !ok {
			continue
		}
		perms := make([]string, 0, len(list))
		for _, p := range list {
			if s, ok := p.(string); ok {
				perms = append(perms, s)
			}
		}
		out[cid] = perms
	}
	for cid, v := range m {
		if ref, ok := v.(string); ok {
			if list, ok := m[ref].([]any); ok && list != nil {
				out[cid] = append([]string(nil), out[ref]...)
			}
		}
	}
	return out
}

// HasForCluster reports whether perm is granted in clusterID. The all-cluster
// entry ("*") is always consulted; the concrete cluster's entry is consulted
// when clusterID is a real id. Matching reuses the wildcard rules: exact, full
// "*", and prefix globs like "resource.*".
func (m PermissionMatrix) HasForCluster(perm, clusterID string) bool {
	if matchAny(m["*"], perm) {
		return true
	}
	if clusterID != "" && clusterID != "*" {
		return matchAny(m[clusterID], perm)
	}
	return false
}

// MatchAny reports whether perm is granted by any entry of perms, wildcard
// entries ("*", "k8s.pods.*") included.
func MatchAny(perms []string, perm string) bool { return matchAny(perms, perm) }

func matchAny(perms []string, perm string) bool {
	for _, pp := range perms {
		if permMatches(pp, perm) {
			return true
		}
	}
	return false
}

// permMatches compares a granted pattern with a required permission key by
// dot-separated segment: "*" alone grants everything; a "*" segment matches
// exactly one segment ("resource.*.read" → "resource.pod.read"); a trailing
// "*" matches the rest ("ai.tool.*" → "ai.tool.k8s_scale"). The seeded system
// roles rely on the middle form, so it must be honoured by every validator
// (Go here, ai-service security.py, frontend utils/permissions.ts).
//
// It runs for every key of a role on every checked request, so it allocates nothing: most keys hold no "*" and stop at
// the first comparison.
func permMatches(pattern, perm string) bool {
	if pattern == "*" || pattern == perm {
		return true
	}
	if !strings.Contains(pattern, "*") {
		return false
	}
	for {
		seg, patternRest, patternMore := strings.Cut(pattern, ".")
		have, permRest, permMore := strings.Cut(perm, ".")
		if seg == "*" && !patternMore {
			return true
		}
		if seg != "*" && seg != have {
			return false
		}
		if !patternMore || !permMore {
			return patternMore == permMore
		}
		pattern, perm = patternRest, permRest
	}
}
