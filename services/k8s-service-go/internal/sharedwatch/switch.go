// Package sharedwatch holds what the shared live lists of k8s-service decide by: the switch that says which watches
// may be shared (the chart's limits, narrowed while the server runs) and the feed a shared watch reads its events
// from. The sharing itself is internal/ws's (one feed of a kind per cluster sent to every live list of it whose
// person may list and watch that kind); nothing here talks to a cluster.
package sharedwatch

import (
	"errors"
	"slices"
)

// The groups of shared live lists: the node list (/api/v1/nodes), the lists of the cluster's other kinds, the kinds no
// namespace has, and the lists of the namespaced kinds, of one namespace or of every namespace.
const (
	GroupNodes         = "nodes"
	GroupClusterScoped = "clusterScoped"
	GroupNamespaced    = "namespaced"
)

// Kinds are the kinds an off list and features.sharedWatch.excludeKinds may name, by the resource a watch of them names,
// each with its group: the cluster's kinds but nodes, and the namespaced kinds. Secrets are none of them. The table is
// groups 2 and 3 of the watch kind groups of internal/ws (watchKindGroups) without their aliases, which a test there
// holds it to.
var Kinds = map[string]string{
	"namespaces": GroupClusterScoped, "persistentvolumes": GroupClusterScoped, "storageclasses": GroupClusterScoped,
	"volumeattachments": GroupClusterScoped, "ingressclasses": GroupClusterScoped, "priorityclasses": GroupClusterScoped,
	"runtimeclasses": GroupClusterScoped, "customresourcedefinitions": GroupClusterScoped,
	"validatingwebhookconfigurations": GroupClusterScoped, "mutatingwebhookconfigurations": GroupClusterScoped,
	"clusterroles": GroupClusterScoped, "clusterrolebindings": GroupClusterScoped, "gatewayclasses": GroupClusterScoped,
	"deviceclasses": GroupClusterScoped, "resourceslices": GroupClusterScoped,

	"pods": GroupNamespaced, "services": GroupNamespaced, "events": GroupNamespaced,
	"persistentvolumeclaims": GroupNamespaced, "configmaps": GroupNamespaced, "endpoints": GroupNamespaced,
	"serviceaccounts": GroupNamespaced, "limitranges": GroupNamespaced, "resourcequotas": GroupNamespaced,
	"deployments": GroupNamespaced, "statefulsets": GroupNamespaced, "daemonsets": GroupNamespaced,
	"replicasets": GroupNamespaced, "jobs": GroupNamespaced, "cronjobs": GroupNamespaced, "ingresses": GroupNamespaced,
	"networkpolicies": GroupNamespaced, "endpointslices": GroupNamespaced, "gateways": GroupNamespaced,
	"httproutes": GroupNamespaced, "grpcroutes": GroupNamespaced, "referencegrants": GroupNamespaced,
	"backendtlspolicies": GroupNamespaced, "roles": GroupNamespaced, "rolebindings": GroupNamespaced,
	"horizontalpodautoscalers": GroupNamespaced, "verticalpodautoscalers": GroupNamespaced,
	"resourceclaims": GroupNamespaced, "resourceclaimtemplates": GroupNamespaced, "leases": GroupNamespaced,
	"poddisruptionbudgets": GroupNamespaced,
}

// Limits are what the chart lets share (features.sharedWatch): the ceiling every reading of the switch stays under.
// Nothing changed while the server runs can share more than this.
type Limits struct {
	Enabled bool // features.sharedWatch.enabled: off, nothing is shared
	Nodes   bool // features.sharedWatch.nodes: the node list
	// ClusterScoped is features.sharedWatch.clusterScoped: the lists of the cluster's other kinds, only with Nodes on
	// (the chart refuses it alone), so the groups are turned on in their order.
	ClusterScoped bool
	// Namespaced is features.sharedWatch.namespaced: the lists of the namespaced kinds, only with ClusterScoped on (the
	// chart refuses it without), one shared watch per kind and namespace.
	Namespaced bool
	// ExcludeKinds are features.sharedWatch.excludeKinds: kinds of Kinds whose lists keep a watch per person.
	ExcludeKinds    []string
	ExcludeClusters []string // features.sharedWatch.excludeClusters: registered cluster ids never shared
	// ListReads is features.sharedWatch.listReads: a list screen's read of a kind whose live lists share a watch is
	// read once as kubeast:cache for everyone asking it at one moment who may list it (SharesListReads).
	ListReads bool
	// FirstRows is features.sharedWatch.firstRows: a live list on a hub that asked for them gets its first rows over
	// its socket from the list read once as kubeast:cache, instead of reading the list itself (SharesFirstRows).
	FirstRows bool
	// FirstRowsCheck is features.sharedWatch.firstRowsCheck: before first rows go, the list is read again as the
	// person and they go only when the two are the same bytes (ChecksFirstRows).
	FirstRowsCheck bool
}

func (l Limits) groupOn(group string) bool {
	if !l.Enabled || !l.Nodes {
		return false
	}
	switch group {
	case GroupNodes:
		return true
	case GroupClusterScoped:
		return l.ClusterScoped
	case GroupNamespaced:
		return l.ClusterScoped && l.Namespaced
	}
	return false
}

// UnknownKinds are the names of kinds that are not in Kinds: the chart refuses them, and a server given them shares
// what it would without them.
func UnknownKinds(kinds []string) []string {
	var unknown []string
	for _, k := range kinds {
		if _, ok := Kinds[k]; !ok {
			unknown = append(unknown, k)
		}
	}
	return unknown
}

// Off is the list of what is turned off while the server runs, which only narrows Limits. A switch read with nothing
// in it shares what the chart lets share.
type Off struct {
	All      bool     `json:"all"`
	Groups   []string `json:"groups"`
	Kinds    []string `json:"kinds"`
	Clusters []string `json:"clusters"`
	// ListReads turns off the list reads read once for everyone (Limits.ListReads) alone, the watches still shared. A
	// list stored before it reads false; a server before it reads the list without it.
	ListReads bool `json:"listReads,omitempty"`
	// FirstRows turns off the live lists' first rows (Limits.FirstRows) alone, the list reads and the watches still
	// shared. A list stored before it reads false; a server before it reads the list without it.
	FirstRows bool `json:"firstRows,omitempty"`
	// CheckFirstRows turns on the first rows' compare mode (ChecksFirstRows), which only sends fewer of them: a list
	// stored before it reads false; a server before it reads the list without it.
	CheckFirstRows bool `json:"checkFirstRows,omitempty"`
}

// errNotAGroup and errNotAKind refuse an off list naming what no group holds: a reader keeps the switch it had.
var (
	errNotAGroup = errors.New("not a group of the shared live lists")
	errNotAKind  = errors.New("not a kind of the shared live lists")
	// ErrBadDoc is a stored off list that is not one (not its JSON): a reader keeps the switch it had.
	ErrBadDoc = errors.New("the stored off list is not one")
)

// Check refuses an off list that names a group or kind no shared live list has (a Secret above all): the writer
// refuses it, and a reader keeps the switch it had rather than read one it does not understand.
func (o Off) Check() error {
	for _, g := range o.Groups {
		if g != GroupNodes && g != GroupClusterScoped && g != GroupNamespaced {
			return errNotAGroup
		}
	}
	// The node list is turned off by its group.
	if len(UnknownKinds(o.Kinds)) > 0 {
		return errNotAKind
	}
	return nil
}

// Snapshot is one reading of the switch: the chart's limits narrowed by the off list of Version. A Snapshot is never
// changed; a new reading is a new one.
type Snapshot struct {
	limits Limits
	off    Off
	// Version is the off list's version, 0 when there is none and -1 before the first reading.
	Version int64
}

// Unread is the switch before its first reading, which shares nothing.
func Unread(limits Limits) *Snapshot {
	return &Snapshot{limits: limits, Version: -1}
}

// NewSnapshot is limits narrowed by off at version.
func NewSnapshot(limits Limits, off Off, version int64) *Snapshot {
	return &Snapshot{limits: limits, off: off, Version: version}
}

// Shares says whether the live lists of group on cluster may share a watch: the chart lets it, the off list names
// neither it, its cluster nor everything, and the switch has been read since the server started.
func (s *Snapshot) Shares(cluster, group string) bool {
	if s == nil || s.Version < 0 || !s.limits.groupOn(group) {
		return false
	}
	if slices.Contains(s.limits.ExcludeClusters, cluster) {
		return false
	}
	if s.off.All || slices.Contains(s.off.Groups, group) || slices.Contains(s.off.Clusters, cluster) {
		return false
	}
	return true
}

// SharesKind is Shares for the lists of kind (a resource of Kinds, or nodes) in group: neither the chart's
// excludeKinds nor the off list names the kind either.
func (s *Snapshot) SharesKind(cluster, group, kind string) bool {
	if !s.Shares(cluster, group) {
		return false
	}
	if group == GroupNodes {
		return kind == GroupNodes
	}
	return Kinds[kind] == group && !slices.Contains(s.limits.ExcludeKinds, kind) && !slices.Contains(s.off.Kinds, kind)
}

// SharesListReads says whether the list screens' reads of kind (a resource of Kinds) on cluster may be read once for
// everyone asking: the chart's listReads is on, the off list does not turn them off, and the kind's live lists may
// share a watch (SharesKind), so every switch that turns a kind's watch back to each person turns its reads back too.
func (s *Snapshot) SharesListReads(cluster, kind string) bool {
	if s == nil || !s.limits.ListReads || s.off.ListReads {
		return false
	}
	return s.SharesKind(cluster, Kinds[kind], kind)
}

// SharesFirstRows says whether a live list of kind (a resource of Kinds) on cluster may get its first rows from the list
// read once as kubeast:cache: the chart's firstRows is on, the off list does not turn them off, and the kind's list
// reads are shared (SharesListReads), so every switch that turns a kind's reads back to each person turns its first
// rows back too.
func (s *Snapshot) SharesFirstRows(cluster, kind string) bool {
	if s == nil || !s.limits.FirstRows || s.off.FirstRows {
		return false
	}
	return s.SharesListReads(cluster, kind)
}

// ChecksFirstRows says whether first rows are compared with the person's own read before they go: the chart's
// firstRowsCheck or the off list's checkFirstRows.
func (s *Snapshot) ChecksFirstRows() bool {
	return s != nil && (s.limits.FirstRowsCheck || s.off.CheckFirstRows)
}

// Any says whether anything may be shared under this reading's limits, read or not: off, the server makes no hub.
func (s *Snapshot) Any() bool {
	return s != nil && s.limits.groupOn(GroupNodes)
}
