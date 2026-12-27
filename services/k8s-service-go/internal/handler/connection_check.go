package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	authorizationv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
	"github.com/junginho0901/kubeast/services/pkg/response"
	"golang.org/x/sync/singleflight"
)

// Admin → Clusters → Check asks a cluster's authorizer and its stores, as the admin who pressed the button, and answers
// what is missing with the piece that fixes it (internal/connectioncheck holds the rows). Nothing runs in the background:
// a press is about 28 requests to the API server, at most 50 with custom roles, and the answer stands 30 s per cluster and
// person in this pod (the cache is per pod, docs/high-availability.md).
const (
	connectionCheckTTL      = 30 * time.Second
	connectionCheckDeadline = 20 * time.Second
	connectionCheckWorkers  = 4
	// connectionCheckRoles caps the custom role groups asked about; the rest is counted, not asked.
	connectionCheckRoles  = 20
	connectionCheckWindow = time.Hour
)

// connectionCheckKey carries the config_version of the cluster's bundle: a change of its settings or label names is not
// answered from before it.
type connectionCheckKey struct {
	cluster, who string
	// source is the store name the request asked for ("" the default)
	source  string
	version int64
}

type connectionCheckEntry struct {
	at   time.Time
	resp connectioncheck.Response
}

var connectionChecks = struct {
	mu      sync.Mutex
	entries map[connectionCheckKey]connectionCheckEntry
	flight  singleflight.Group
}{entries: map[connectionCheckKey]connectionCheckEntry{}}

// forgetConnectionChecks drops every kept answer (tests).
func forgetConnectionChecks() {
	connectionChecks.mu.Lock()
	connectionChecks.entries = map[connectionCheckKey]connectionCheckEntry{}
	connectionChecks.mu.Unlock()
}

// ConnectionCheck handles GET /api/v1/connection-check.
func (h *Handler) ConnectionCheck(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if !holdsClusterRegistration(payload) {
		response.Error(w, http.StatusForbidden, "forbidden: requires "+auth.PermClustersCreate+" or "+auth.PermClustersUpdate+" permission")
		return
	}
	id, _ := cluster.FromContext(r.Context())
	key := connectionCheckKey{cluster: string(id), who: payload.CacheIdentity(string(id)), version: h.svc.ConfigVersionOf(r.Context(), string(id)), source: logsearch.SourceName(r.Context())}
	now := time.Now()
	connectionChecks.mu.Lock()
	if e, hit := connectionChecks.entries[key]; hit && now.Sub(e.at) < connectionCheckTTL {
		connectionChecks.mu.Unlock()
		out := e.resp
		out.Cached = true
		response.JSON(w, http.StatusOK, out)
		return
	}
	connectionChecks.mu.Unlock()
	// The run is shared by whoever asks the same thing at once; it goes on when the first asker leaves.
	v, _, _ := connectionChecks.flight.Do(key.cluster+"|"+key.who+"|"+key.source+"|"+strconv.FormatInt(key.version, 10), func() (interface{}, error) {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), connectionCheckDeadline)
		defer cancel()
		resp := h.runConnectionCheck(ctx, id, payload)
		connectionChecks.mu.Lock()
		for k, e := range connectionChecks.entries {
			if time.Since(e.at) >= connectionCheckTTL {
				delete(connectionChecks.entries, k)
			}
		}
		connectionChecks.entries[key] = connectionCheckEntry{at: time.Now(), resp: resp}
		connectionChecks.mu.Unlock()
		return resp, nil
	})
	response.JSON(w, http.StatusOK, v.(connectioncheck.Response))
}

// StoreServices handles GET /internal/clusters/{id}/store-services: the store Services the cluster's search found and the
// Read-proxy grant each needs, for auth-service to hand a person who registered the cluster with a code.
func (h *Handler) StoreServices(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok {
		response.Error(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if !holdsClusterRegistration(payload) {
		response.Error(w, http.StatusForbidden, "forbidden: requires "+auth.PermClustersCreate+" or "+auth.PermClustersUpdate+" permission")
		return
	}
	id := cluster.ID(chi.URLParam(r, "id"))
	ctx, cancel := context.WithTimeout(cluster.WithID(r.Context(), id), connectionCheckDeadline)
	defer cancel()
	c := &connCheck{h: h, ctx: ctx, id: string(id), payload: payload}
	if cs, err := h.svc.ClientsetFor(ctx); err == nil {
		c.cs = cs
	}
	c.stores = h.svc.StoreServices(ctx)
	if h.logSearch != nil {
		status := h.logSearch.Status(ctx, c.id)
		if ref, ok := logServiceOf(status); ok {
			c.logService = &ref
		}
	}
	type service struct {
		Store     string `json:"store"`
		Namespace string `json:"namespace"`
		Service   string `json:"service"`
		Port      int32  `json:"port"`
		ProxyName string `json:"proxy_name"`
	}
	out := []service{}
	found := c.found()
	for _, f := range found {
		out = append(out, service{Store: f.store, Namespace: f.ns, Service: f.name, Port: f.port, ProxyName: f.want})
	}
	// one Role and RoleBinding per namespace, holding the names the cluster's Role has and every Service found there
	var yamls []string
	for _, ns := range found.namespaces() {
		text, err := c.proxyFix(ns, found)
		if err != nil {
			response.Error(w, http.StatusBadGateway, err.Error())
			return
		}
		yamls = append(yamls, text)
	}
	response.JSON(w, http.StatusOK, map[string]interface{}{"services": out, "read_proxy_yaml": strings.Join(yamls, "---\n")})
}

// foundStore is a store Service a search found.
type foundStore struct {
	store, ns, name string
	port            int32
	want            string // as services/proxy names it
}

type foundStores []foundStore

func (f foundStores) namespaces() []string {
	var out []string
	for _, s := range f {
		if !slices.Contains(out, s.ns) {
			out = append(out, s.ns)
		}
	}
	slices.Sort(out)
	return out
}

// logServiceOf is the Service the log store is read from, from its status, when it is one.
func logServiceOf(status map[string]interface{}) (logsearch.ServiceRef, bool) {
	if via, _ := status["via"].(string); via != "service" {
		return logsearch.ServiceRef{}, false
	}
	ref, err := logsearch.ParseService(statusText(status, "endpoint"))
	return ref, err == nil
}

// found lists the Prometheus, OpenCost and log store Services the searches found.
func (c *connCheck) found() foundStores {
	var out foundStores
	for _, s := range c.stores {
		out = append(out, foundStore{s.Store, s.Namespace, s.Name, s.Port, connectioncheck.ProxyName(s.Name, s.Port, false)})
	}
	if l := c.logService; l != nil {
		out = append(out, foundStore{"loki", l.Namespace, l.Name, l.Port, l.ProxyName()})
	}
	return out
}

// proxyFix is the Role and RoleBinding of a namespace that let the Read group get every Service found there: the names
// the cluster's Role has already, joined with theirs, so a Role is never replaced by one Service's.
func (c *connCheck) proxyFix(ns string, found foundStores) (string, error) {
	var wants, existing []string
	for _, f := range found {
		if f.ns == ns {
			wants = append(wants, f.want)
		}
	}
	if c.cs != nil {
		role, err := c.cs.RbacV1().Roles(ns).Get(c.ctx, connectioncheck.ViewerProxyRoleName, metav1.GetOptions{})
		switch {
		case err == nil:
			existing = connectioncheck.ExistingProxyNames(role)
		case !isNotFound(err):
			return "", fmt.Errorf("could not read the Role %s in %s: %s", connectioncheck.ViewerProxyRoleName, ns, askedErr(err))
		}
	}
	return connectioncheck.ViewerProxyFix(ns, existing, wants, c.h.investigatorOn()), nil
}

func (h *Handler) investigatorOn() bool { return h.cfg.AlertInvestigationEnabled && h.cfg.AIEnabled }

func (h *Handler) alertEngineOn() bool { return h.cfg.AlertingMode == "c" }

// connCheck is one run.
type connCheck struct {
	h       *Handler
	ctx     context.Context
	id      string
	payload auth.TokenPayload
	cs      *kubernetes.Clientset

	mu     sync.Mutex
	probe  connectioncheck.Probe
	stores []k8s.StoreService
	// the Services the log store is read from, found in its status
	logService *logsearch.ServiceRef
	promOK     bool
}

type checkTask struct {
	section string
	run     func() []connectioncheck.Row
}

// runTasks runs the tasks four at a time and gives their rows back in the order of the tasks.
func (c *connCheck) runTasks(tasks []checkTask) [][]connectioncheck.Row {
	out := make([][]connectioncheck.Row, len(tasks))
	sem := make(chan struct{}, connectionCheckWorkers)
	var wg sync.WaitGroup
	for i, t := range tasks {
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			out[i] = t.run()
		}()
	}
	wg.Wait()
	return out
}

func (h *Handler) runConnectionCheck(ctx context.Context, id cluster.ID, payload auth.TokenPayload) connectioncheck.Response {
	ctx = cluster.WithID(auth.WithPayload(ctx, payload), id)
	c := &connCheck{h: h, ctx: ctx, id: string(id), payload: payload}
	sections := map[string][]connectioncheck.Row{}
	order := []string{connectioncheck.SectionConnection, connectioncheck.SectionRBAC, connectioncheck.SectionStores, connectioncheck.SectionSwitches}
	collect := func(tasks []checkTask) {
		for i, rows := range c.runTasks(tasks) {
			sections[tasks[i].section] = append(sections[tasks[i].section], rows...)
		}
	}

	// the credential's own connection first: the version and who the credential is shape what comes after
	probe, perr := h.svc.ProbeIdentity(ctx, id, clusterProbeTimeout)
	c.probe = connectioncheck.Probe{Version: probe.Version, Server: probe.Server, UID: probe.UID, User: probe.User, Groups: probe.Groups,
		ReviewErr: response.Logged(probe.ReviewErr), ExecCommand: probe.ExecCommand}
	if probe.ReviewErr == "" {
		c.probe.ReviewErr = ""
	}
	if perr != nil {
		c.probe.Err = response.WithAddress(perr)
	}
	sections[connectioncheck.SectionConnection] = connectioncheck.ConnectionRows(c.probe)
	sections[connectioncheck.SectionConnection] = append(sections[connectioncheck.SectionConnection],
		connectioncheck.ServerVersionRow(c.probe.Version, h.cfg.InPlaceResizeEnabled))
	if cs, err := h.svc.ClientsetFor(ctx); err == nil {
		c.cs = cs
	}

	impersonation := h.cfg.ImpersonationEnabled
	rbac := func(run func() []connectioncheck.Row) checkTask {
		if !impersonation {
			return checkTask{connectioncheck.SectionRBAC, func() []connectioncheck.Row { return nil }}
		}
		return checkTask{connectioncheck.SectionRBAC, run}
	}
	if !impersonation {
		sections[connectioncheck.SectionRBAC] = []connectioncheck.Row{{ID: "rbac_groups", State: connectioncheck.Off,
			Detail: "auth.impersonation.enabled is off: requests go out as the credential, and the kubeast:* groups are not used"}}
	}
	collect([]checkTask{
		rbac(c.rbacRows),
		rbac(c.customRoleRows),
		rbac(c.flowSchemaRows),
		rbac(func() []connectioncheck.Row { return []connectioncheck.Row{c.sharedReadRow()} }),
		{connectioncheck.SectionStores, c.metricsServerRow},
		{connectioncheck.SectionStores, c.prometheusRows},
		{connectioncheck.SectionStores, c.openCostRow},
		{connectioncheck.SectionStores, c.logRows},
		{connectioncheck.SectionStores, c.traceRows},
		{connectioncheck.SectionStores, c.crdRow},
		{connectioncheck.SectionSwitches, c.switchRows},
	})
	// what the searches found is known now: ask for each Service's proxy grant, and read the metrics a found Prometheus has
	c.stores = h.svc.StoreServices(ctx)
	collect([]checkTask{
		rbac(c.viewerProxyRows),
		rbac(c.alertEngineRows),
		{connectioncheck.SectionStores, c.metricRows},
	})

	now := time.Now().UTC()
	resp := connectioncheck.Response{Cluster: string(id), CheckedAt: now.Format(time.RFC3339), FreshUntil: now.Add(connectionCheckTTL).Format(time.RFC3339)}
	for _, s := range order {
		resp.Sections = append(resp.Sections, connectioncheck.Section{ID: s, Rows: sections[s]})
	}
	connectioncheck.Localize(resp.Sections)
	return resp
}

// askedErr is why a question to the cluster or a store failed, as the cluster's registrar reads it (this check is
// theirs alone, holdsClusterRegistration): where it went stays, since "what fails and why" is what the check is for;
// query strings and credentials are removed, as in the log.
func askedErr(err error) string { return response.WithAddress(err) }

// review asks the cluster whether the user in these groups may do what the attributes say, as the person who pressed the
// button: the request carries that person (a custom role without create on subjectaccessreviews gets Err).
func (c *connCheck) review(user string, groups []string, ra *authorizationv1.ResourceAttributes) connectioncheck.Answer {
	if c.cs == nil {
		return connectioncheck.Answer{Err: "no client for this cluster"}
	}
	res, err := c.cs.AuthorizationV1().SubjectAccessReviews().Create(c.ctx, &authorizationv1.SubjectAccessReview{
		Spec: authorizationv1.SubjectAccessReviewSpec{User: user, Groups: groups, ResourceAttributes: ra},
	}, metav1.CreateOptions{})
	if err != nil {
		return connectioncheck.Answer{Err: askedErr(err)}
	}
	return connectioncheck.Answer{Allowed: res.Status.Allowed}
}

func (c *connCheck) rbacRows() []connectioncheck.Row {
	var rows []connectioncheck.Row
	qs := connectioncheck.Questions(c.h.investigatorOn(), c.h.alertEngineOn())
	var batch []connectioncheck.Question
	var answers []connectioncheck.Answer
	flush := func() {
		if len(batch) > 0 {
			rows = append(rows, connectioncheck.AnswerRow(batch[0].Row, c.id, batch, answers))
		}
		batch, answers = nil, nil
	}
	for _, q := range qs {
		if len(batch) > 0 && batch[0].Row != q.Row {
			flush()
		}
		user, groups := connectioncheck.Subject(q.Role, c.id)
		batch = append(batch, q)
		answers = append(answers, c.review(user, groups, &authorizationv1.ResourceAttributes{
			Verb: q.Verb, Group: q.Group, Resource: q.Resource, Subresource: q.Subresource, Name: q.Name}))
	}
	flush()
	return rows
}

// alertEngineRows asks, with alerting.mode c, whether the credential may act as the alert engine and whether the
// engine may read each Prometheus Service the search found.
func (c *connCheck) alertEngineRows() []connectioncheck.Row {
	if !c.h.alertEngineOn() {
		return nil
	}
	var rows []connectioncheck.Row
	group := connectioncheck.Row{ID: "alert_engine_group", State: connectioncheck.Unchecked, Detail: "the credential's identity is not known, so what it may impersonate is not asked"}
	if c.probe.User != "" {
		ans := c.review(c.probe.User, c.probe.Groups, &authorizationv1.ResourceAttributes{Verb: "impersonate", Resource: "groups", Name: auth.GroupAlertEngine})
		group = connectioncheck.AnswerRow("alert_engine_group", c.id,
			[]connectioncheck.Question{{Verb: "impersonate", Resource: "groups", Name: auth.GroupAlertEngine, Want: true}}, []connectioncheck.Answer{ans})
		// the credential's identity is not one of the check's subjects, so the line to type names it
		if ans.Err != "" {
			group.Verify = "kubectl --context <cluster> auth can-i impersonate groups/" + auth.GroupAlertEngine + " --as=<credential user>"
		}
	}
	rows = append(rows, group)
	user, groups := connectioncheck.Subject(connectioncheck.RoleAlertEngine, c.id)
	for _, f := range c.found() {
		if f.store != "prometheus" {
			continue
		}
		ans := c.review(user, groups, &authorizationv1.ResourceAttributes{Verb: "get", Resource: "services", Subresource: "proxy", Namespace: f.ns, Name: f.want})
		rows = append(rows, connectioncheck.AlertEngineProxyRow(f.ns, f.want, ans.Allowed, ans.Err))
	}
	return rows
}

// customRoleRows asks whether the credential may impersonate each custom role's group, the groups the chart binds
// (IMPERSONATION_CUSTOM_ROLES); a credential's identity that is not known leaves the row unchecked.
func (c *connCheck) customRoleRows() []connectioncheck.Row {
	roles := splitRoles(os.Getenv("IMPERSONATION_CUSTOM_ROLES"))
	if len(roles) == 0 {
		return nil
	}
	if c.probe.User == "" {
		return []connectioncheck.Row{{ID: "custom_role_groups", State: connectioncheck.Unchecked, Detail: "the credential's identity is not known, so what it may impersonate is not asked"}}
	}
	var bad []string
	asked, unasked := 0, 0
	for i, role := range roles {
		if i >= connectionCheckRoles {
			unasked = len(roles) - i
			break
		}
		group := connectioncheck.CustomRoleGroup(role, c.id)
		if group == "" {
			continue
		}
		ans := c.review(c.probe.User, c.probe.Groups, &authorizationv1.ResourceAttributes{Verb: "impersonate", Resource: "groups", Name: group})
		asked++
		if ans.Err != "" {
			return []connectioncheck.Row{{ID: "custom_role_groups", State: connectioncheck.Unchecked, Detail: "could not ask the cluster: " + ans.Err,
				Verify: "kubectl --context <cluster> auth can-i impersonate groups/" + group + " --as=<credential user>"}}
		}
		if !ans.Allowed {
			bad = append(bad, group)
		}
	}
	row := connectioncheck.Row{ID: "custom_role_groups", State: connectioncheck.Ok, Detail: fmt.Sprintf("the credential may impersonate the %d custom role groups asked", asked)}
	if len(bad) > 0 {
		row.State = connectioncheck.Missing
		row.Detail = "the credential may not impersonate: " + strings.Join(bad, ", ")
		row.Fix = &connectioncheck.Fix{Kind: "command", Text: "scripts/render-target-rbac.sh -f values.yaml | kubectl --context <cluster> apply -f -", Doc: connectioncheck.DocRBAC}
	}
	if unasked > 0 {
		row.Detail += fmt.Sprintf("; %d more not checked", unasked)
	}
	return []connectioncheck.Row{row}
}

func splitRoles(s string) []string {
	var out []string
	for _, r := range strings.Split(s, ",") {
		if r = strings.TrimSpace(r); r != "" {
			out = append(out, r)
		}
	}
	return out
}

// flowSchemaRows reads the FlowSchemas as the person: present and with a priority level that exists, or not installed.
func (c *connCheck) flowSchemaRows() []connectioncheck.Row {
	const id = "flowschemas"
	if c.cs == nil || connectioncheck.MinorOf(c.probe.Version) < 29 {
		return []connectioncheck.Row{{ID: id, State: connectioncheck.Off, Detail: "FlowSchemas need Kubernetes 1.29 or later"}}
	}
	list, err := c.cs.FlowcontrolV1().FlowSchemas().List(c.ctx, metav1.ListOptions{})
	if err != nil {
		return []connectioncheck.Row{{ID: id, State: connectioncheck.Unchecked, Detail: "could not ask the cluster: " + askedErr(err),
			Verify: "kubectl --context <cluster> get flowschema kubeast-cache kubeast"}}
	}
	have := map[string]bool{}
	dangling := false
	for _, fs := range list.Items {
		if fs.Name != "kubeast-cache" && fs.Name != "kubeast" {
			continue
		}
		have[fs.Name] = true
		for _, cond := range fs.Status.Conditions {
			if string(cond.Type) == "Dangling" && string(cond.Status) == "True" {
				dangling = true
			}
		}
	}
	switch {
	case len(have) == 0:
		return []connectioncheck.Row{{ID: id, State: connectioncheck.Off, Detail: "no FlowSchemas kubeast-cache and kubeast (multicluster.flowSchemas is off by default)"}}
	case len(have) < 2:
		return []connectioncheck.Row{{ID: id, State: connectioncheck.Warn, Detail: "only one of the FlowSchemas kubeast-cache and kubeast is there"}}
	case dangling:
		return []connectioncheck.Row{{ID: id, State: connectioncheck.Warn, Detail: "a FlowSchema names a priority level the cluster does not have (Dangling True), so the API server ignores it"}}
	}
	return []connectioncheck.Row{{ID: id, State: connectioncheck.Ok, Detail: "kubeast-cache and kubeast are there and their level exists"}}
}

func (c *connCheck) sharedReadRow() connectioncheck.Row {
	if !c.h.cfg.SharedReadChecks {
		return connectioncheck.Row{ID: "shared_read_checks", State: connectioncheck.Off, Detail: "auth.impersonation.sharedReadChecks.enabled is off"}
	}
	if k8s.SharedReadChecksExcluded(cluster.ID(c.id)) {
		return connectioncheck.Row{ID: "shared_read_checks", State: connectioncheck.Off, Detail: "this cluster is in auth.impersonation.sharedReadChecks.excludeClusters"}
	}
	return connectioncheck.Row{ID: "shared_read_checks", State: connectioncheck.Manual,
		Detail: "the API cannot answer whether every authorizer of the cluster holds the premise: run the checks of \"Read checks shared by group\" in docs/cluster-requirements.md §1, the first of which is",
		Verify: "kubectl --context <cluster> -n kube-system get pod -l component=kube-apiserver -o yaml | grep -E 'authorization-(mode|config)'"}
}

// viewerProxyRows asks, for each Service the search found, whether the Read group may get it through the API server proxy.
func (c *connCheck) viewerProxyRows() []connectioncheck.Row {
	found := c.found()
	var rows []connectioncheck.Row
	user, groups := connectioncheck.ViewerGroups(c.id)
	for _, f := range found {
		// the proxy subresource of that one Service, which is what the Read group lacks: `view` holds services itself
		ans := c.review(user, groups, &authorizationv1.ResourceAttributes{Verb: "get", Resource: "services", Subresource: "proxy", Namespace: f.ns, Name: f.want})
		fix := ""
		if !ans.Allowed && ans.Err == "" {
			text, err := c.proxyFix(f.ns, found)
			if err != nil {
				ans = connectioncheck.Answer{Err: err.Error()}
			}
			fix = text
		}
		rows = append(rows, connectioncheck.ViewerProxyRow(f.store, f.ns, f.want, fix, ans.Allowed, ans.Err))
	}
	return rows
}

func isNotFound(err error) bool {
	var status interface{ Status() metav1.Status }
	if errors.As(err, &status) {
		return status.Status().Reason == metav1.StatusReasonNotFound
	}
	return false
}

func (c *connCheck) discovery() (map[string]bool, error) {
	lists, err := c.h.svc.GetAPIResources(c.ctx)
	if err != nil {
		return nil, err
	}
	have := map[string]bool{}
	for _, l := range lists {
		group, _, _ := strings.Cut(l.GroupVersion, "/")
		if !strings.Contains(l.GroupVersion, "/") {
			group = ""
		}
		have[group] = true
		for _, r := range l.APIResources {
			have[group+"/"+r.Name] = true
		}
	}
	return have, nil
}

func (c *connCheck) metricsServerRow() []connectioncheck.Row {
	have, err := c.discovery()
	if err != nil {
		return []connectioncheck.Row{{ID: "metrics_server", State: connectioncheck.Unchecked, Detail: "discovery could not be read: " + askedErr(err), Verify: "kubectl --context <cluster> get --raw /apis/metrics.k8s.io"}}
	}
	if have["metrics.k8s.io"] {
		return []connectioncheck.Row{{ID: "metrics_server", State: connectioncheck.Ok, Detail: "metrics.k8s.io is served"}}
	}
	if slices.Contains(c.h.svc.APIGroupsNotAnswering(c.ctx), "metrics.k8s.io") {
		// installed: nothing to install, the service behind it is what to look at
		return []connectioncheck.Row{{ID: "metrics_server", State: connectioncheck.Warn, Detail: "metrics.k8s.io is registered and does not answer",
			Verify: "kubectl --context <cluster> get apiservice v1beta1.metrics.k8s.io"}}
	}
	return []connectioncheck.Row{{ID: "metrics_server", State: connectioncheck.Missing, Detail: "metrics.k8s.io is not served: the node list, Monitoring and the node drawer show no usage",
		Fix:    &connectioncheck.Fix{Kind: "command", Text: "helm install metrics-server metrics-server/metrics-server --version 3.14.0 -n kube-system", Doc: connectioncheck.DocMetrics},
		Verify: "kubectl --context <cluster> get --raw /apis/metrics.k8s.io"}}
}

func (c *connCheck) crdRow() []connectioncheck.Row {
	have, err := c.discovery()
	if err != nil {
		return []connectioncheck.Row{{ID: "crds", State: connectioncheck.Unchecked, Detail: "discovery could not be read: " + askedErr(err)}}
	}
	var present, absent, silent []string
	failed := c.h.svc.APIGroupsNotAnswering(c.ctx)
	for _, k := range []struct{ group, name string }{{"wgpolicyk8s.io", "PolicyReport"}, {"autoscaling.k8s.io", "VerticalPodAutoscaler"}, {"gateway.networking.k8s.io", "Gateway API"}} {
		if have[k.group] {
			present = append(present, k.name)
		} else if slices.Contains(failed, k.group) {
			silent = append(silent, k.name)
		} else {
			absent = append(absent, k.name)
		}
	}
	detail := "served: " + orNone(present) + "; not served: " + orNone(absent) + " (the screens of an absent kind stay empty)"
	state := connectioncheck.Ok
	if len(silent) > 0 {
		state, detail = connectioncheck.Warn, detail+"; registered and not answering: "+strings.Join(silent, ", ")
	}
	return []connectioncheck.Row{{ID: "crds", State: state, Detail: detail}}
}

func orNone(items []string) string {
	if len(items) == 0 {
		return "none"
	}
	return strings.Join(items, ", ")
}

func statusText(status map[string]interface{}, key string) string {
	s, _ := status[key].(string)
	return s
}

const serviceValueFix = "name the store by its URL, or clear its cluster value and tenant if it holds this cluster's series only"

func (c *connCheck) prometheusRows() []connectioncheck.Row {
	if !k8s.PrometheusFeatureEnabled() {
		return []connectioncheck.Row{{ID: "prometheus", State: connectioncheck.Off, Detail: "features.prometheus.enabled is off"}}
	}
	return c.prometheusRowsOf(c.h.svc.PrometheusStatus(c.ctx))
}

// prometheusRowsOf is the rows of the status read.
func (c *connCheck) prometheusRowsOf(status map[string]interface{}) []connectioncheck.Row {
	if why := c.h.svc.PrometheusSharedProblem(c.ctx); why != "" {
		// red, and no read of the store goes out for the rows below: they would all be refused
		fix := "set this cluster's cluster value (the cluster label value its series carry in the shared store); it is read again once it is set"
		if why == k8s.ErrPrometheusServiceValue.Error() {
			fix = serviceValueFix
		}
		return []connectioncheck.Row{{ID: "prometheus", State: connectioncheck.Missing, Detail: why,
			Fix: &connectioncheck.Fix{Kind: "values", Text: fix, Doc: connectioncheck.DocPrometheus}}}
	}
	if down, _ := status["unanswered"].(bool); down {
		return []connectioncheck.Row{promDownRow(status)}
	}
	if avail, _ := status["available"].(bool); avail {
		c.mu.Lock()
		c.promOK = true
		c.mu.Unlock()
		row := connectioncheck.Row{ID: "prometheus", State: connectioncheck.Ok, Detail: "Prometheus answers at " + statusText(status, "endpoint")}
		if refused, _ := status["unverified"].(bool); refused {
			row.State, row.Detail = connectioncheck.Warn, "Prometheus is at "+statusText(status, "endpoint")+"; the API server refused Kubeast's health read, so whether it answers is not checked"
		}
		if n, _ := status["others"].(int); n > 0 {
			row.Detail += fmt.Sprintf(". %d more Service(s) also look like a Prometheus; name the one to read in the cluster's settings if it is not this", n)
		}
		// the other registered stores are judged by their registration alone: no read goes out to them
		if notes := c.h.svc.PrometheusStoreNotes(c.ctx); len(notes) > 0 {
			row.State, row.Detail = connectioncheck.Warn, row.Detail+". "+strings.Join(notes, ". ")
			fix := serviceValueFix
			if notes[0] == k8s.PrometheusStoreMixedWarning {
				fix = "set this cluster's cluster value"
			}
			row.Fix = &connectioncheck.Fix{Kind: "values", Text: fix, Doc: connectioncheck.DocPrometheus}
		}
		return []connectioncheck.Row{row}
	}
	return []connectioncheck.Row{{ID: "prometheus", State: connectioncheck.Missing, Detail: response.Logged(statusText(status, "message")),
		Fix: &connectioncheck.Fix{Kind: "values", Text: "see the Prometheus step", Doc: connectioncheck.DocPrometheus}}}
}

// promDownRow is the row of a Prometheus found before that does not answer now.
func promDownRow(status map[string]interface{}) connectioncheck.Row {
	return connectioncheck.Row{ID: "prometheus", State: connectioncheck.Missing, Unanswered: true, Detail: "Prometheus at " + statusText(status, "endpoint") + " is there and does not answer",
		Fix: &connectioncheck.Fix{Kind: "values", Text: "check that the pods behind the Prometheus Service are ready", Doc: connectioncheck.DocPrometheus}}
}

func (c *connCheck) openCostRow() []connectioncheck.Row {
	if !k8s.CostFeatureEnabled() {
		return []connectioncheck.Row{{ID: "opencost", State: connectioncheck.Off, Detail: "features.cost.enabled is off"}}
	}
	status := c.h.svc.CostStatus(c.ctx)
	if avail, _ := status["available"].(bool); avail {
		return []connectioncheck.Row{{ID: "opencost", State: connectioncheck.Ok, Detail: "OpenCost found at " + statusText(status, "endpoint")}}
	}
	if failed, _ := status["check_failed"].(bool); failed {
		// the search could not look: neither found nor absent, and nothing to install
		return []connectioncheck.Row{{ID: "opencost", State: connectioncheck.Unchecked, Detail: statusText(status, "message")}}
	}
	return []connectioncheck.Row{{ID: "opencost", State: connectioncheck.Missing, Detail: statusText(status, "message"),
		Fix: &connectioncheck.Fix{Kind: "values", Text: "see the OpenCost step", Doc: connectioncheck.DocStack + "#opencost"}}}
}

func (c *connCheck) logRows() []connectioncheck.Row {
	h := c.h
	if h.logSearch == nil {
		return []connectioncheck.Row{{ID: "log_store", State: connectioncheck.Off, Detail: "features.logSearch.enabled is off"}}
	}
	if err := h.logSearch.SourceProblem(c.ctx, c.id); err != nil {
		return []connectioncheck.Row{{ID: "log_store", State: connectioncheck.Missing, Detail: err.Error()}}
	}
	status := h.logSearch.Status(c.ctx, c.id)
	if ref, ok := logServiceOf(status); ok {
		c.mu.Lock()
		c.logService = &ref
		c.mu.Unlock()
	}
	if avail, _ := status["available"].(bool); !avail {
		return []connectioncheck.Row{{ID: "log_store", State: connectioncheck.Missing, Detail: response.Logged(statusText(status, "message")),
			Fix: &connectioncheck.Fix{Kind: "values", Text: "see the Loki step", Doc: connectioncheck.DocLoki}}}
	}
	rows := []connectioncheck.Row{{ID: "log_store", State: connectioncheck.Ok, Detail: "the log store answers"}}
	now := time.Now()
	res, err := h.logSearch.Labels(c.ctx, logsearch.LabelsRequest{Cluster: c.id, Start: now.Add(-connectionCheckWindow), End: now})
	if err != nil {
		if errors.Is(err, cluster.ErrSharedStoreNoValue) {
			return []connectioncheck.Row{{ID: "log_store", State: connectioncheck.Missing, Detail: err.Error(),
				Fix: &connectioncheck.Fix{Kind: "values", Text: "set this cluster's cluster value (the cluster label value its streams carry in the shared store); it is read again once it is set", Doc: connectioncheck.DocLoki}}}
		}
		return append(rows, connectioncheck.Row{ID: "log_labels", State: connectioncheck.Unchecked, Detail: "the label names could not be read: " + askedErr(err)})
	}
	kind := h.logSearch.Kind(c.ctx, c.id)
	labelsOf := func(l logsearch.Labels) connectioncheck.LogLabels {
		return connectioncheck.LogLabels{Kind: kind, Cluster: l.Cluster, Namespace: l.Namespace, Pod: l.Pod, Container: l.Container, Service: l.Service, PodInMetadata: l.PodInMetadata}
	}
	cfg, base := labelsOf(h.logSearch.ConfigOf(c.ctx, c.id).Labels), labelsOf(h.logSearch.BaseConfigOf(c.ctx, c.id).Labels)
	ignored := h.logSearch.NamesIgnored(c.ctx, c.id)
	if saved := h.logSearch.Names; ignored != "" && saved != nil {
		// the saved names are not used, so cfg holds the install's service label: a suggestion built on it would drop the saved one
		if n := saved(c.ctx, c.id); n != nil && n.Service != "" {
			cfg.Service = n.Service
		}
	}
	row := connectioncheck.LogLabelsRowWith(cfg, base, res.Values, nil)
	if row.State != connectioncheck.Ok {
		// The list above is read with the cluster's matcher and the namespace matcher every search adds, so it is empty
		// or lacks a name where the names are not the ones read: ask for the names alone, at most a few reads of the table.
		if probe, err := h.logSearch.NameProbe(c.ctx, c.id, now.Add(-connectionCheckWindow), now); err == nil && len(probe.Names) > 0 {
			row = connectioncheck.LogLabelsRowWith(cfg, base, res.Values, &connectioncheck.LogProbe{Cluster: probe.Cluster, Names: probe.Names})
		}
	}
	if ignored != "" {
		row = connectioncheck.NamesNotUsed(row, ignored)
	}
	return append(rows, row)
}

func (c *connCheck) traceRows() []connectioncheck.Row {
	h := c.h
	if h.traceStore == nil {
		return []connectioncheck.Row{{ID: "trace_store", State: connectioncheck.Off, Detail: "features.traceStore.enabled is off"}}
	}
	if err := h.traceStore.SourceProblem(c.ctx, c.id); err != nil {
		return []connectioncheck.Row{{ID: "trace_store", State: connectioncheck.Missing, Detail: err.Error()}}
	}
	if !h.traceStore.Configured(c.ctx, c.id) {
		return []connectioncheck.Row{{ID: "trace_store", State: connectioncheck.Missing, Detail: "no trace store for this cluster: list it in features.traceStore.clusters or name its own store in Admin → Clusters",
			Fix: &connectioncheck.Fix{Kind: "values", Text: "see the Tempo step", Doc: connectioncheck.DocTempo}}}
	}
	now := time.Now()
	res, err := h.traceStore.Tags(c.ctx, traces.Scope{Cluster: c.id}, "resource", "", now.Add(-connectionCheckWindow), now)
	if err != nil {
		return []connectioncheck.Row{{ID: "trace_store", State: connectioncheck.Missing, Unanswered: !errors.Is(err, traces.ErrNotServed) && !errors.Is(err, traces.ErrServiceRefused), Detail: "the trace store did not answer: " + askedErr(err),
			Fix: &connectioncheck.Fix{Kind: "values", Text: "see the Tempo step", Doc: connectioncheck.DocTempo}}}
	}
	install := h.traceStore.Config()
	clusterAttr, namespaceAttr, value := h.traceStore.AttributesOf(c.ctx, c.id)
	eff := connectioncheck.TraceAttrs{Cluster: clusterAttr, Namespace: namespaceAttr}
	base := connectioncheck.TraceAttrs{Cluster: install.ClusterAttribute, Namespace: install.NamespaceAttribute}
	var present []string
	for _, names := range res.Scopes {
		present = append(present, names...)
	}
	row := connectioncheck.TraceAttributesRowWith(eff, base, value, present, nil)
	kind := h.traceStore.Kind(c.ctx, c.id)
	jaeger := kind == traces.BackendJaeger
	if jaeger {
		// Jaeger's query API answers a fixed tag list (service.name and the intrinsics), not what the spans carry
		row = connectioncheck.Row{ID: "trace_attributes", State: connectioncheck.Unchecked, Detail: "Jaeger's query API lists no resource attributes, so they are not compared", Verify: jaegerVerify}
	}
	if kind == traces.BackendTempo && row.State != connectioncheck.Ok {
		// A tag list is not a complete list of what the spans carry (it is empty under another cluster attribute and can
		// lack names the spans have): read the attributes off the spans themselves, in one search (Tempo only).
		probe, err := h.traceStore.AttributeProbe(c.ctx, c.id, connectioncheck.TraceNamespaceNames(), now.Add(-connectionCheckWindow), now)
		if err != nil {
			row.Detail += "; the span search failed: " + askedErr(err)
		} else if probe.Cluster != "" {
			if probe.Cluster == eff.Cluster {
				row = connectioncheck.TraceAttributesRowWith(eff, base, value, unionNames(present, probe.Names), nil)
			} else if !slices.Contains(present, eff.Cluster) {
				// the tag list names the cluster attribute in use, so another name in a sample of spans is no reason to switch
				row = connectioncheck.TraceAttributesRowWith(eff, base, value, nil, &connectioncheck.TraceProbe{Cluster: probe.Cluster, Names: probe.Names})
			}
		}
	}
	if why := h.traceStore.NamesIgnored(c.ctx, c.id); why != "" {
		row = connectioncheck.NamesNotUsed(row, why)
	}
	store := connectioncheck.Row{ID: "trace_store", State: connectioncheck.Ok, Detail: "the trace store answers"}
	if jaeger {
		// the tag list above is fixed and sent no request, so nothing was asked of the store
		store = connectioncheck.Row{ID: "trace_store", State: connectioncheck.Unchecked, Detail: "Jaeger was not asked: its tag list is fixed, so the check sends it no request", Verify: jaegerVerify}
	}
	return []connectioncheck.Row{store, row}
}

// jaegerVerify is the read of Jaeger's query API by hand, for the rows the check leaves unchecked.
const jaegerVerify = "curl -s <jaeger-query-url>/api/v3/services"

// unionNames is a followed by the names of b that a lacks.
func unionNames(a, b []string) []string {
	out := slices.Clone(a)
	for _, n := range b {
		if !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	return out
}

// metricRows asks the cluster's Prometheus what series it has: one query for the presence of each, one for the nodes'
// instance labels, one for the CloudWatch exporter.
func (c *connCheck) metricRows() []connectioncheck.Row {
	c.mu.Lock()
	ok := c.promOK
	c.mu.Unlock()
	if !ok {
		return nil
	}
	ids := connectioncheck.PresenceIDs(k8s.CostFeatureEnabled(), c.h.cfg.CallGraphEnabled)
	var rows []connectioncheck.Row
	if res, err := c.h.svc.PrometheusQuery(c.ctx, connectioncheck.PresenceQuery(ids)); err != nil {
		rows = append(rows, connectioncheck.Row{ID: "metric_presence", State: connectioncheck.Unchecked, Detail: "Prometheus could not be asked: " + askedErr(err)})
	} else {
		var found []string
		for _, r := range res {
			if m, _ := r.Metric["m"].(string); m != "" {
				found = append(found, m)
			}
		}
		row := connectioncheck.PresenceRow(ids, found)
		if name, value, shared := c.h.svc.PrometheusSharedLabel(c.ctx); shared {
			row = connectioncheck.SharedStoreNote(row, found, name, value)
		}
		if why := c.h.svc.MetricsNameNotUsed(c.ctx, c.id); why != "" {
			row = connectioncheck.NamesNotUsed(row, why)
		}
		rows = append(rows, row)
	}
	rows = append(rows, c.nodeMatchRow(), c.awsExporterRow())
	return rows
}

// awsExporterRow reads what a CloudWatch exporter in the cluster left in Prometheus; Kubeast asks AWS nothing.
func (c *connCheck) awsExporterRow() connectioncheck.Row {
	label := k8s.PrometheusNamespaceLabelName()
	res, err := c.h.svc.PrometheusQuery(c.ctx, connectioncheck.AWSExporterQuery(label))
	if err != nil {
		return connectioncheck.Row{ID: "aws_exporter", State: connectioncheck.Unchecked, Detail: "Prometheus could not be asked: " + askedErr(err)}
	}
	var samples []connectioncheck.AWSSample
	for _, r := range res {
		part, _ := r.Metric["m"].(string)
		namespace, _ := r.Metric[label].(string)
		account, _ := r.Metric["account_id"].(string)
		exported, _ := r.Metric["exported_namespace"].(string)
		samples = append(samples, connectioncheck.AWSSample{Part: part, Namespace: namespace, Exported: exported, Account: account, Value: r.Value})
	}
	sharedName, sharedValue, _ := c.h.svc.PrometheusSharedLabel(c.ctx)
	return connectioncheck.AWSExporterRow(samples, label, sharedName, sharedValue, namespaceLimitedReadsOn())
}

// namespaceLimitedReadsOn: either switch lets a grant limited to namespaces read the cluster's Prometheus, the console's
// reads or the query pool's (that pod's switch, which the chart also puts into the shared config).
func namespaceLimitedReadsOn() bool {
	return k8s.PrometheusNamespaceScopedOn() || pkgconfig.EnvSwitch("QUERY_POOL_NAMESPACE_SCOPE")
}

func (c *connCheck) nodeMatchRow() connectioncheck.Row {
	res, err := c.h.svc.PrometheusQuery(c.ctx, `group by (instance) (node_load1) or group by (instance) (label_replace(system_cpu_load_average_1m, "instance", "$1", "k8s_node_name", "(.*)"))`)
	if err != nil {
		return connectioncheck.Row{ID: "node_label_match", State: connectioncheck.Unchecked, Detail: "Prometheus could not be asked: " + askedErr(err)}
	}
	var instances []string
	for _, r := range res {
		if in, _ := r.Metric["instance"].(string); in != "" {
			instances = append(instances, in)
		}
	}
	// one page of nodes as the person: GetNodes would start the overview informers for a screen that asks once, and one
	// instance matching one node is all the row needs
	if c.cs == nil {
		return connectioncheck.Row{ID: "node_label_match", State: connectioncheck.Unchecked, Detail: "no client for this cluster"}
	}
	list, err := c.cs.CoreV1().Nodes().List(c.ctx, metav1.ListOptions{Limit: 500})
	if err != nil {
		return connectioncheck.Row{ID: "node_label_match", State: connectioncheck.Unchecked, Detail: "the node list could not be read: " + askedErr(err),
			Verify: "kubectl --context <cluster> get nodes -o wide"}
	}
	var nodes []connectioncheck.Node
	for _, n := range list.Items {
		node := connectioncheck.Node{Name: n.Name}
		for _, a := range n.Status.Addresses {
			node.IPs = append(node.IPs, a.Address)
		}
		nodes = append(nodes, node)
	}
	return connectioncheck.NodeMatchRow(instances, nodes)
}

// switchRows say which features Kubeast has on, from what it holds; a feature that is off asks nothing above.
func (c *connCheck) switchRows() []connectioncheck.Row {
	h := c.h
	sw := func(name string, on bool, value string) connectioncheck.Row {
		if on {
			return connectioncheck.Row{ID: "switch_" + name, State: connectioncheck.Ok, Detail: value + " is on"}
		}
		return connectioncheck.Row{ID: "switch_" + name, State: connectioncheck.Off, Detail: value + " is off"}
	}
	rows := []connectioncheck.Row{
		sw("prometheus", k8s.PrometheusFeatureEnabled(), "features.prometheus.enabled"),
		sw("cost", k8s.CostFeatureEnabled(), "features.cost.enabled"),
		sw("logsearch", h.logSearch != nil, "features.logSearch.enabled"),
		sw("tracestore", h.traceStore != nil, "features.traceStore.enabled"),
		sw("callgraph", h.cfg.CallGraphEnabled, "features.callGraph.enabled"),
		sw("alertinvestigation", h.investigatorOn(), "features.alertInvestigation.enabled"),
	}
	slices.SortStableFunc(rows, func(a, b connectioncheck.Row) int { return strings.Compare(a.ID, b.ID) })
	return rows
}
