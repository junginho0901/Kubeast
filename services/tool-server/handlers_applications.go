package main

// The applications tool: the Applications screen's rows, or one application's objects. Both are read from
// k8s-service as the user, so a grant's namespaces and the cluster's RBAC hold there. The counts and what was not read
// come before the lists: the model reads a long answer, indented, cut at its tool result length.

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

const (
	appToolRows       = 50
	appToolObjects    = 200
	appToolNamespaces = 10 // of one kind or application; the rest are counted
	appToolStopped    = 3
	appToolSimilar    = 10
)

type appToolRef struct {
	// of a reason in the workload's own word: the word of a failing Pod it owns
	PodStatus string `json:"pod_status,omitempty"`
	Kind      string `json:"kind"`
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
	Status    string `json:"status,omitempty"`
	Why       string `json:"why,omitempty"`
}

type appToolPods struct {
	Ready int `json:"ready"`
	Total int `json:"total"`
	Error int `json:"error"`
}

type appToolRow struct {
	Key            string         `json:"key"`
	Name           string         `json:"name"`
	Source         string         `json:"source"`
	Status         string         `json:"status"`
	Reason         *appToolRef    `json:"reason,omitempty"`
	Stopped        []appToolRef   `json:"stopped,omitempty"`
	StoppedTotal   int            `json:"stopped_total,omitempty"`
	Namespaces     []string       `json:"namespaces"`
	MoreNamespaces int            `json:"more_namespaces,omitempty"`
	Workloads      map[string]int `json:"workloads,omitempty"`
	Pods           *appToolPods   `json:"pods,omitempty"` // none where a namespace of the application did not read Pods
	NotRead        []string       `json:"not_read,omitempty"`
}

// appToolKind is one kind that was not read; no namespaces says it was read nowhere.
type appToolKind struct {
	Kind       string   `json:"kind"`
	Namespaces []string `json:"namespaces"`
}

// appToolUnread is the kinds that were not read in the same namespaces, as the answer says them.
type appToolUnread struct {
	Kinds           []string `json:"kinds"`
	NotReadAnywhere bool     `json:"not_read_anywhere,omitempty"`
	Namespaces      []string `json:"namespaces,omitempty"`
	MoreNamespaces  int      `json:"more_namespaces,omitempty"`
}

type appToolList struct {
	Applications        []appToolRow   `json:"applications"`
	None                map[string]int `json:"none"`
	NotRead             map[string]int `json:"not_read"`
	KindsNotRead        []appToolKind  `json:"kinds_not_read"`
	LimitedToNamespaces bool           `json:"limited_to_namespaces"`
}

type appToolObject struct {
	Kind          string `json:"kind"`
	Namespace     string `json:"namespace,omitempty"`
	Name          string `json:"name"`
	State         string `json:"state,omitempty"`
	Status        string `json:"status,omitempty"`
	Stopped       string `json:"stopped,omitempty"`
	LastScheduled string `json:"last_scheduled,omitempty"`
	LastSuccess   string `json:"last_success,omitempty"`
	FailedJob     string `json:"failed_job,omitempty"`
	FailedAt      string `json:"failed_at,omitempty"`
	StuckJob      string `json:"stuck_job,omitempty"`
}

type appToolDetail struct {
	Key                 string          `json:"key"`
	Name                string          `json:"name"`
	Source              string          `json:"source"`
	Status              string          `json:"status"`
	Reason              *appToolRef     `json:"reason"`
	Stopped             []appToolRef    `json:"stopped"`
	StoppedTotal        int             `json:"stopped_total"`
	Namespaces          []string        `json:"namespaces"`
	Objects             []appToolObject `json:"objects"`
	Counts              map[string]int  `json:"counts"`
	Total               int             `json:"total"`
	SearchedNamespaces  []string        `json:"searched_namespaces"`
	LimitedToNamespaces bool            `json:"limited_to_namespaces"`
	ClusterScopedRead   bool            `json:"cluster_scoped_read"`
	KindsNotRead        []appToolKind   `json:"kinds_not_read"`
	NotTold             int             `json:"not_told"`
}

func handleApplications(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	asked := strings.TrimSpace(argString(args, "application", ""))
	namespace := argString(args, "namespace", "")
	// a key holds a slash and a name does not
	if strings.Contains(asked, "/") {
		return applicationByKey(ctx, headers, asked, namespace)
	}
	list, out, err := readApplicationList(ctx, headers, namespace)
	if err != nil || out != "" {
		return out, err
	}
	if asked == "" {
		return applicationList(list, namespace)
	}
	named := applicationsNamed(list.Applications, asked)
	switch len(named) {
	case 0:
		note := "No application of this name among workloads, Pods, Services, Ingresses and PersistentVolumeClaims"
		if unreadSome(sumCounts(list.NotRead), list.KindsNotRead, list.LimitedToNamespaces, namespace) {
			note += " in what was read"
		}
		note += ". An application of other kinds alone is not listed; it is read by its key, <namespace>/<name>, " +
			"or argocd/<name>/<installation id, often empty> for an Argo CD app."
		return noApplication(asked, namespace, note, namesContaining(list.Applications, asked), sumCounts(list.NotRead),
			list.KindsNotRead, list.LimitedToNamespaces)
	case 1:
		d, out, err := readApplicationObjects(ctx, headers, named[0].Key, namespace)
		if err != nil || out != "" {
			return out, err
		}
		if !d.found() {
			return noApplicationOfKey(named[0].Key, namespace, d)
		}
		return applicationObjects(d)
	}
	return applicationCandidates(asked, "Several applications have this name; call again with the key of one.", named, list)
}

// applicationByKey reads the key as asked. Where it has no object, an Argo CD key of two parts is read with the closing
// slash of one without an installation id, then a listed key that differs only by the slash, and else the applications of
// the key's name are the candidates.
func applicationByKey(ctx context.Context, headers http.Header, key, namespace string) (string, error) {
	d, out, err := readApplicationObjects(ctx, headers, key, namespace)
	if err != nil || out != "" {
		return out, err
	}
	if d.found() {
		return applicationObjects(d)
	}
	// an application that the list does not hold has no listed key to compare with
	if parts := strings.Split(key, "/"); len(parts) == 2 && parts[0] == "argocd" && parts[1] != "" {
		other, out, err := readApplicationObjects(ctx, headers, key+"/", namespace)
		if err != nil || out != "" {
			return out, err
		}
		if other.found() {
			return applicationObjects(other)
		}
	}
	list, out, err := readApplicationList(ctx, headers, namespace)
	if err != nil || out != "" {
		return out, err
	}
	trimmed := strings.TrimRight(key, "/")
	var same []string
	for _, row := range list.Applications {
		if row.Key != key && strings.TrimRight(row.Key, "/") == trimmed {
			same = append(same, row.Key)
		}
	}
	if len(same) == 1 {
		other, out, err := readApplicationObjects(ctx, headers, same[0], namespace)
		if err != nil || out != "" {
			return out, err
		}
		if other.found() {
			return applicationObjects(other)
		}
	}
	parts := strings.Split(trimmed, "/")
	part := parts[len(parts)-1]
	if len(parts) == 3 && parts[0] == "argocd" { // argocd/<name>/<installation id>
		part = parts[1]
	}
	name, err := url.PathUnescape(part)
	if err == nil {
		if named := applicationsNamed(list.Applications, name); len(named) > 0 {
			note := "No application of this key; these have the name in it."
			if unreadSome(d.NotTold, d.KindsNotRead, d.LimitedToNamespaces, namespace) {
				note = "No application of this key in what was read; these have the name in it."
			}
			return applicationCandidates(key, note, named, list)
		}
	}
	return noApplicationOfKey(key, namespace, d)
}

func applicationsNamed(rows []appToolRow, name string) (named []appToolRow) {
	for _, row := range rows {
		if row.Name == name {
			named = append(named, row)
		}
	}
	return named
}

func namesContaining(rows []appToolRow, asked string) (names []string) {
	for _, row := range rows {
		if strings.Contains(strings.ToLower(row.Name), strings.ToLower(asked)) {
			names = append(names, row.Name)
		}
	}
	slices.Sort(names)
	names = slices.Compact(names)
	return names[:min(len(names), appToolSimilar)]
}

func applicationCandidates(asked, note string, named []appToolRow, list appToolList) (string, error) {
	type candidate struct {
		Key            string   `json:"key"`
		Source         string   `json:"source"`
		Status         string   `json:"status"`
		Namespaces     []string `json:"namespaces"`
		MoreNamespaces int      `json:"more_namespaces,omitempty"`
	}
	candidates := make([]candidate, 0, min(len(named), appToolRows))
	for _, row := range named[:min(len(named), appToolRows)] {
		n := min(len(row.Namespaces), appToolNamespaces)
		candidates = append(candidates, candidate{row.Key, row.Source, row.Status, row.Namespaces[:n], len(row.Namespaces) - n})
	}
	return marshalOrdered(map[string]interface{}{"application": asked, "candidates_total": len(named), "note": note,
		"application_not_read": sumCounts(list.NotRead), "kinds_not_read": groupKinds(list.KindsNotRead),
		"limited_to_namespaces": list.LimitedToNamespaces, "candidates": candidates},
		[]string{"application", "candidates_total", "note", "application_not_read", "kinds_not_read", "limited_to_namespaces"},
		[]string{"candidates"})
}

func readApplicationList(ctx context.Context, headers http.Header, namespace string) (list appToolList, out string, err error) {
	out, err = readApplicationsReply(ctx, headers, "/applications", namespace, url.Values{}, &list)
	return list, out, err
}

func readApplicationObjects(ctx context.Context, headers http.Header, key, namespace string) (d appToolDetail, out string, err error) {
	out, err = readApplicationsReply(ctx, headers, "/applications/objects", namespace, url.Values{"app": {key}}, &d)
	return d, out, err
}

// readApplicationsReply reads path into into; out is the answer of a failure that is said rather than returned.
func readApplicationsReply(ctx context.Context, headers http.Header, path, namespace string, q url.Values, into interface{}) (string, error) {
	if namespace != "" {
		q.Set("namespaces", namespace)
	}
	status, body, err := k8sServiceGet(ctx, headers, path, q)
	if err != nil {
		return "", err
	}
	if _, out, err := featureReply("applications", "", status, body); err != nil || out != "" {
		return out, err
	}
	if err := json.Unmarshal(body, into); err != nil {
		return "", fmt.Errorf("applications: unreadable reply: %w", err)
	}
	return "", nil
}

func sumCounts(by map[string]int) (n int) {
	for _, v := range by {
		n += v
	}
	return n
}

func groupKinds(kinds []appToolKind) []appToolUnread {
	out := []appToolUnread{}
	at := map[string]int{}
	for _, k := range kinds {
		same := strings.Join(k.Namespaces, "/") // no namespace name holds a slash
		if i, ok := at[same]; ok {
			out[i].Kinds = append(out[i].Kinds, k.Kind)
			continue
		}
		n := min(len(k.Namespaces), appToolNamespaces)
		at[same] = len(out)
		out = append(out, appToolUnread{Kinds: []string{k.Kind}, NotReadAnywhere: len(k.Namespaces) == 0,
			Namespaces: k.Namespaces[:n], MoreNamespaces: len(k.Namespaces) - n})
	}
	return out
}

// appRowKinds is the kinds a row counts.
var appRowKinds = []string{"Deployment", "StatefulSet", "DaemonSet", "Rollout", "CronJob", "Job", "Pod"}

// markUnread takes off a row the counts of a kind that one of its namespaces did not read, and names the kind.
func markUnread(r *appToolRow, kinds []appToolKind) {
	for _, k := range kinds {
		if !slices.Contains(appRowKinds, k.Kind) || len(k.Namespaces) > 0 &&
			!slices.ContainsFunc(r.Namespaces, func(ns string) bool { return slices.Contains(k.Namespaces, ns) }) {
			continue
		}
		r.NotRead = append(r.NotRead, k.Kind)
		if k.Kind == "Pod" {
			r.Pods = nil
		} else {
			delete(r.Workloads, k.Kind)
		}
	}
}

// appStatusOrder is the statuses, problems first.
var appStatusOrder = []string{"error", "warning", "unknown", "healthy", "none"}

func applicationList(list appToolList, namespace string) (string, error) {
	rank := func(status string) int { return slices.Index(appStatusOrder, status) }
	rows := list.Applications
	slices.SortStableFunc(rows, func(a, b appToolRow) int {
		return cmp.Or(cmp.Compare(rank(a.Status), rank(b.Status)), cmp.Compare(a.Name, b.Name), cmp.Compare(a.Key, b.Key))
	})
	byStatus := struct {
		Error   int `json:"error"`
		Warning int `json:"warning"`
		Unknown int `json:"unknown"`
		Healthy int `json:"healthy"`
		None    int `json:"none"`
	}{}
	for _, row := range rows {
		switch row.Status {
		case "error":
			byStatus.Error++
		case "warning":
			byStatus.Warning++
		case "unknown":
			byStatus.Unknown++
		case "healthy":
			byStatus.Healthy++
		default:
			byStatus.None++
		}
	}
	total := len(rows)
	rows = rows[:min(total, appToolRows)]
	for i := range rows {
		r := &rows[i]
		markUnread(r, list.KindsNotRead) // before the namespaces are cut
		if n := len(r.Namespaces); n > appToolNamespaces {
			r.Namespaces, r.MoreNamespaces = r.Namespaces[:appToolNamespaces], n-appToolNamespaces
		}
		if n := len(r.Stopped); n > appToolStopped {
			r.Stopped, r.StoppedTotal = r.Stopped[:appToolStopped], max(r.StoppedTotal, n)
		}
	}
	reply := map[string]interface{}{"applications_total": total, "by_status": byStatus, "no_application": sumCounts(list.None),
		"application_not_read": sumCounts(list.NotRead), "kinds_not_read": groupKinds(list.KindsNotRead),
		"limited_to_namespaces": list.LimitedToNamespaces, "applications": rows}
	if namespace != "" {
		reply["namespace"] = namespace
	}
	if total > len(rows) {
		reply["applications_listed"] = len(rows)
	}
	return marshalOrdered(reply, []string{"namespace", "applications_total", "applications_listed", "by_status", "no_application",
		"application_not_read", "kinds_not_read", "limited_to_namespaces"}, []string{"applications"})
}

func unreadSome(notRead int, kinds []appToolKind, limited bool, namespace string) bool {
	return notRead > 0 || len(kinds) > 0 || limited || namespace != ""
}

// noApplication is the answer of a name or key with no object in what was read. It does not say there is none where
// something was not read.
func noApplication(asked, namespace, note string, similar []string, notRead int, kinds []appToolKind, limited bool) (string, error) {
	reply := map[string]interface{}{"application": asked, "found": false, "note": note, "application_not_read": notRead,
		"kinds_not_read": groupKinds(kinds), "limited_to_namespaces": limited}
	if namespace != "" {
		reply["namespace"] = namespace
	}
	if len(similar) > 0 {
		reply["similar_names"] = similar
	}
	return marshalOrdered(reply, []string{"application", "found", "note", "similar_names", "namespace", "application_not_read",
		"limited_to_namespaces", "kinds_not_read"}, nil)
}

func noApplicationOfKey(key, namespace string, d appToolDetail) (string, error) {
	note := "No application of this key."
	if unreadSome(d.NotTold, d.KindsNotRead, d.LimitedToNamespaces, namespace) {
		note = "No application of this key in what was read."
	}
	return noApplication(key, namespace, note, nil, d.NotTold, d.KindsNotRead, d.LimitedToNamespaces)
}

func (d appToolDetail) found() bool { return d.Total > 0 || d.Name != "" }

// stateRank puts the objects with a problem first; one that is not counted has no state.
func stateRank(state string) int {
	switch state {
	case "error":
		return 0
	case "warning":
		return 1
	case "":
		return 3
	}
	return 2
}

// applicationObjects answers one application. Its status is app_status: a "status" of an answer is read as the call's own.
func applicationObjects(d appToolDetail) (string, error) {
	slices.SortStableFunc(d.Objects, func(a, b appToolObject) int { return cmp.Compare(stateRank(a.State), stateRank(b.State)) })
	objects := d.Objects[:min(len(d.Objects), appToolObjects)]
	searched := interface{}("every namespace")
	if n := len(d.SearchedNamespaces); n > appToolNamespaces {
		searched = append(append([]string{}, d.SearchedNamespaces[:appToolNamespaces]...), fmt.Sprintf("and %d more", n-appToolNamespaces))
	} else if n > 0 {
		searched = d.SearchedNamespaces
	}
	reply := map[string]interface{}{"name": d.Name, "key": d.Key, "source": d.Source, "app_status": d.Status,
		"objects_total": d.Total, "counts_by_kind": d.Counts, "application_not_read": d.NotTold,
		"kinds_not_read": groupKinds(d.KindsNotRead), "searched_namespaces": searched,
		"limited_to_namespaces": d.LimitedToNamespaces, "objects": objects}
	if d.Reason != nil {
		reply["reason"] = d.Reason
	}
	if len(d.Stopped) > 0 {
		reply["stopped"], reply["stopped_total"] = d.Stopped, max(d.StoppedTotal, len(d.Stopped))
	}
	if !d.ClusterScopedRead {
		reply["cluster_scoped_read"] = false
	}
	// the server lists only some of a kind with many, and this answer only the first objects
	if len(objects) < d.Total {
		reply["objects_listed"] = len(objects)
	}
	return marshalOrdered(reply, []string{"name", "key", "source", "app_status", "reason", "stopped", "stopped_total",
		"objects_total", "objects_listed", "counts_by_kind", "application_not_read", "searched_namespaces",
		"limited_to_namespaces", "cluster_scoped_read", "kinds_not_read"}, []string{"objects"})
}
