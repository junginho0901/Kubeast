package templates

import (
	"io/fs"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

func TestEveryTemplateIsAValidDashboardThatNamesItself(t *testing.T) {
	all := All()
	entries, _ := fs.ReadDir(files, "files")
	if len(all) != len(entries) || len(all) < 6 {
		t.Fatalf("%d templates for %d files", len(all), len(entries))
	}
	seen := map[string]bool{}
	for _, tpl := range all {
		d := tpl.Dashboard
		if probs := model.Validate(&d); len(probs) != 0 {
			t.Errorf("%s: %v", tpl.ID, probs)
		}
		if seen[tpl.ID] || tpl.ID == "" || tpl.Title == "" || tpl.Description == "" {
			t.Errorf("%s: id, title and description must be set and the id unique", tpl.ID)
		}
		seen[tpl.ID] = true
		if d.Metadata.Name != tpl.ID || d.Metadata.Title != tpl.Title {
			t.Errorf("%s: the document's name and title must be the template's", tpl.ID)
		}
		if !slices.Contains(d.Metadata.Tags, TagPrefix+tpl.ID) {
			t.Errorf("%s: the document must carry the tag %s%s", tpl.ID, TagPrefix, tpl.ID)
		}
		if d.Metadata.Scope.Cluster != "*" {
			t.Errorf("%s: a template is for the cluster the viewer picks", tpl.ID)
		}
	}
}

func TestEveryTemplateQueryReadsAMetricAndEveryPanelIsPlaced(t *testing.T) {
	for _, tpl := range All() {
		if len(tpl.Requires) == 0 || tpl.Panels == 0 {
			t.Errorf("%s: reads no metric or holds no panel", tpl.ID)
		}
		placed := map[string]bool{}
		for _, it := range tpl.Dashboard.Spec.Layout.Items {
			placed[it.Panel] = true
			if it.X < 0 || it.X+it.W > 24 {
				t.Errorf("%s: %s is off the 24-wide grid", tpl.ID, it.Panel)
			}
		}
		for id, p := range tpl.Dashboard.Spec.Panels {
			if !placed[id] {
				t.Errorf("%s: panel %s is not placed", tpl.ID, id)
			}
			for _, q := range p.Queries {
				if names := RequiredMetrics(&model.Dashboard{Spec: model.Spec{Panels: map[string]model.Panel{id: {Queries: []model.Query{q}}}}}); len(names) == 0 {
					t.Errorf("%s: %s query %s reads no metric name: %s", tpl.ID, id, q.RefID, q.Expr)
				}
			}
		}
	}
}

// The Templates tab asks for all the templates' metric names in one read, which the labels route cuts at 200 values;
// the names go into a regular expression there, so each must be a plain metric name.
func TestOptionalMetricsArePanelMetricsAndAllNamesFitOneRead(t *testing.T) {
	plain := regexp.MustCompile(`^[a-zA-Z_:][a-zA-Z0-9_:]*$`)
	all := map[string]bool{}
	for _, tpl := range All() {
		read := RequiredMetrics(&tpl.Dashboard)
		for _, n := range tpl.Optional {
			if !slices.Contains(read, n) {
				t.Errorf("%s: optional %s is read by no panel", tpl.ID, n)
			}
			if slices.Contains(tpl.Requires, n) {
				t.Errorf("%s: %s is both required and optional", tpl.ID, n)
			}
		}
		for _, n := range read {
			if !plain.MatchString(n) {
				t.Errorf("%s: %q is not a plain metric name", tpl.ID, n)
			}
			all[n] = true
		}
	}
	if len(all) > 200 {
		t.Errorf("the templates read %d metric names, more than one read returns (200)", len(all))
	}
}

func TestNoTemplateHoldsTextFromAnotherProject(t *testing.T) {
	// the files are this project's own; a pasted dashboard of another project carries these marks of its export
	for _, tpl := range All() {
		raw, _ := files.ReadFile("files/" + tpl.ID + ".json")
		for _, mark := range []string{"grafana", "mixin", "__inputs", "datasource", "gnetId", "schemaVersion"} {
			if strings.Contains(strings.ToLower(string(raw)), strings.ToLower(mark)) {
				t.Errorf("%s: holds %q", tpl.ID, mark)
			}
		}
	}
}

func TestPodPanelsAreOfOneNamespaceAndServicePanelsCountServerSpansOnly(t *testing.T) {
	byID := map[string]Template{}
	for _, tpl := range All() {
		byID[tpl.ID] = tpl
	}
	for _, id := range []string{"k8s-workloads"} {
		var ns bool
		for _, v := range byID[id].Dashboard.Spec.Variables {
			ns = ns || v.Name == "namespace" && v.Kind == model.VarQuery && !v.Multi && !v.IncludeAll
		}
		if !ns {
			t.Errorf("%s: no single-choice namespace variable", id)
		}
		for pid, p := range byID[id].Dashboard.Spec.Panels {
			for _, q := range p.Queries {
				if strings.Contains(q.Expr, "sum by (namespace, pod") && !strings.Contains(q.Expr, `namespace="$namespace"`) {
					t.Errorf("%s: %s reads every pod of the cluster: %s", id, pid, q.Expr)
				}
			}
		}
	}
	// pod health counts the whole cluster in every panel: a table of one namespace among them reads as the cluster's
	for pid, p := range byID["k8s-pod-health"].Dashboard.Spec.Panels {
		for _, q := range p.Queries {
			if strings.Contains(q.Expr, "namespace=") {
				t.Errorf("k8s-pod-health: %s reads one namespace beside panels of the cluster: %s", pid, q.Expr)
			}
		}
	}
	for _, id := range []string{"service-overview", "service-overview-otel"} {
		tpl, ok := byID[id]
		if !ok || tpl.Variant != "service-overview" {
			t.Fatalf("%s: missing or not in the service-overview group", id)
		}
		for pid, p := range tpl.Dashboard.Spec.Panels {
			for _, q := range p.Queries {
				if !strings.Contains(q.Expr, `span_kind="SPAN_KIND_SERVER"`) {
					t.Errorf("%s: %s counts spans of every kind: %s", id, pid, q.Expr)
				}
			}
		}
	}
	for _, id := range []string{"service-detail", "service-detail-otel"} {
		tpl, ok := byID[id]
		if !ok || tpl.Variant != "service-detail" {
			t.Fatalf("%s: missing or not in the service-detail group", id)
		}
		for pid, p := range tpl.Dashboard.Spec.Panels {
			for _, q := range p.Queries {
				if strings.Count(q.Expr, `span_kind="SPAN_KIND_SERVER"`) != strings.Count(q.Expr, "traces_") || !strings.Contains(q.Expr, `="$service"`) {
					t.Errorf("%s: %s reads other spans than the service's own server spans: %s", id, pid, q.Expr)
				}
				// series whose status arrives under another label, or under none, say nothing of failures: not 0
				if strings.Contains(q.Expr, "* 0") && !strings.Contains(q.Expr, `status_code!=""}[$__rate_interval])) * 0`) {
					t.Errorf("%s: %s draws 0 for a status that is not known: %s", id, pid, q.Expr)
				}
			}
		}
	}
	// the OpenTelemetry SDK's own server metrics: the service is the job, and series an app's collector renamed to
	// exported_job are not taken for the collector's own
	sdk, ok := byID["service-detail-http"]
	if !ok || sdk.Variant != "service-detail" {
		t.Fatal("service-detail-http: missing or not in the service-detail group")
	}
	for pid, p := range sdk.Dashboard.Spec.Panels {
		for _, q := range p.Queries {
			if n := strings.Count(q.Expr, "http_server_request_duration_seconds_"); n == 0 || strings.Count(q.Expr, `job="$service",exported_job=""`) != n {
				t.Errorf("service-detail-http: %s reads other series than the service's own: %s", pid, q.Expr)
			}
			if strings.Contains(q.Expr, "* 0") && !strings.Contains(q.Expr, `http_response_status_code!=""}[$__rate_interval])) * 0`) {
				t.Errorf("service-detail-http: %s draws 0 for a status that is not known: %s", pid, q.Expr)
			}
		}
	}
	// seconds, the percentiles the panels name, and as failures a 5xx or a request that failed before it got a status
	quantiles := map[string][]string{"latency": {"0.5", "0.95", "0.99"}, "route-p95": {"0.95"}}
	for pid, want := range quantiles {
		p := sdk.Dashboard.Spec.Panels[pid]
		if p.FieldDefaults.Unit != "s" || len(p.Queries) != len(want) {
			t.Fatalf("service-detail-http: %s is in %q with %d queries", pid, p.FieldDefaults.Unit, len(p.Queries))
		}
		for i, q := range p.Queries {
			if !strings.Contains(q.Expr, "histogram_quantile("+want[i]+",") {
				t.Errorf("service-detail-http: %s: not the %s quantile: %s", pid, want[i], q.Expr)
			}
		}
	}
	failed := sdk.Dashboard.Spec.Panels["errors"].Queries[0].Expr
	for _, sel := range []string{`http_response_status_code=~"5.."}`, `http_response_status_code="",error_type!=""}`} {
		if strings.Count(failed, sel) != 1 {
			t.Errorf("service-detail-http: errors do not count %s once: %s", sel, failed)
		}
	}
	if want := []string{"http_server_request_duration_seconds_bucket", "http_server_request_duration_seconds_count"}; !slices.Equal(sdk.Requires, want) {
		t.Errorf("service-detail-http requires %v", sdk.Requires)
	}
	for _, n := range byID["service-overview-otel"].Requires {
		if strings.HasPrefix(n, "traces_spanmetrics_") {
			t.Errorf("the OpenTelemetry variant reads Tempo's name %s", n)
		}
	}
	for _, n := range byID["service-overview"].Requires {
		if strings.HasPrefix(n, "traces_span_metrics_") {
			t.Errorf("the Tempo variant reads the OpenTelemetry name %s", n)
		}
	}
}

// The deployment template picks its pods by ownership: a name pattern would take in an app whose name starts the same.
// What it reads is of one namespace, no series of two collectors is added twice, and it sets no threshold.
func TestTheDeploymentTemplateReadsItsOwnPodsOnce(t *testing.T) {
	var app Template
	for _, tpl := range All() {
		if tpl.ID == "k8s-app" {
			app = tpl
		}
	}
	selector := regexp.MustCompile(`(?:container|kube)_[a-z_]+\{[^}]*\}`)
	// scraped without honor_labels, every row of kube-state-metrics carries the namespace and pod of kube-state-metrics itself
	own := regexp.MustCompile(`(kube_pod_owner|kube_deployment_[a-z_]+)\{[^}]*\}`)
	for _, v := range app.Dashboard.Spec.Variables {
		if v.Query != nil && !strings.Contains(v.Query.Expr, `exported_namespace=""`) {
			t.Errorf("$%s lists the namespace of kube-state-metrics: %s", v.Name, v.Query.Expr)
		}
	}
	for id, p := range app.Dashboard.Spec.Panels {
		if p.FieldDefaults.Thresholds != nil {
			t.Errorf("%s: a threshold nothing grounds", id)
		}
		for _, q := range p.Queries {
			for _, sel := range own.FindAllString(q.Expr, -1) {
				if !strings.Contains(sel, `exported_pod=""`) && !strings.Contains(sel, `exported_namespace=""`) {
					t.Errorf("%s: takes the pod of kube-state-metrics for the deployment's: %s", id, sel)
				}
			}
			// used and limit are of the same containers: one that exited keeps its rate for the window
			if id == "cpu-limit" && strings.Count(q.Expr, "rate(container_cpu_usage_seconds_total{") != strings.Count(q.Expr, "container_cpu_usage_seconds_total{") {
				t.Errorf("%s: counts a container's use and not its limit: %s", id, q.Expr)
			}
			if strings.Contains(q.Expr, `pod=~`) {
				t.Errorf("%s: picks pods by their names: %s", id, q.Expr)
			}
			for _, sel := range selector.FindAllString(q.Expr, -1) {
				if !strings.Contains(sel, `namespace="$namespace"`) && sel != `kube_pod_info{host_network="true"}` {
					t.Errorf("%s: %s reads beyond the namespace", id, sel)
				}
			}
			if id == "replicas" {
				continue
			}
			if !strings.Contains(q.Expr, `owner_name="$deployment"`) || !strings.Contains(q.Expr, "max by (namespace, pod, ") {
				t.Errorf("%s: not the deployment's pods, or a series can be added twice: %s", id, q.Expr)
			}
		}
	}
	if app.Panels != 9 {
		t.Fatalf("k8s-app: %d panels", app.Panels)
	}
}

// A condition has three states. A panel that reads it takes those that are true, or both others: a node whose kubelet
// stopped is "unknown", not "false".
func TestNoTemplateReadsAConditionAndLeavesOutUnknown(t *testing.T) {
	selector := regexp.MustCompile(`kube_[a-z_]*_status_(?:condition|ready|scheduled)\{[^}]*\}`)
	entries, _ := fs.ReadDir(files, "files")
	read := 0
	for _, e := range entries {
		raw, _ := fs.ReadFile(files, "files/"+e.Name())
		for _, q := range selector.FindAllString(strings.ReplaceAll(string(raw), `\"`, `"`), -1) {
			read++
			if !strings.Contains(q, `status="true"`) && !strings.Contains(q, `status=~"false|unknown"`) {
				t.Errorf("%s: %s", e.Name(), q)
			}
		}
	}
	if read == 0 {
		t.Fatal("no condition selector was read")
	}
}
