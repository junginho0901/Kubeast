package connectioncheck

import (
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	rbacv1 "k8s.io/api/rbac/v1"
	"sigs.k8s.io/yaml"
)

func rowByID(rows []Row, id string) Row {
	for _, r := range rows {
		if r.ID == id {
			return r
		}
	}
	return Row{}
}

func TestRowsFromProbe_EmptyUIDSaysImpersonatorMissingOrOld(t *testing.T) {
	rows := ConnectionRows(Probe{Version: "v1.35.0", Server: "https://x", User: "u", Groups: []string{"g"}})
	if r := rowByID(rows, "kube_system_uid"); r.State != Warn || !strings.Contains(r.Detail, "kubeast-impersonator") || !strings.Contains(r.Detail, "2026-11-19") {
		t.Errorf("empty UID row: %+v", r)
	}
	rows = ConnectionRows(Probe{Version: "v1.35.0", Server: "https://x", UID: "abc", User: "u"})
	if r := rowByID(rows, "kube_system_uid"); r.State != Ok {
		t.Errorf("UID row: %+v", r)
	}
	rows = ConnectionRows(Probe{Err: "connection failed"})
	if rowByID(rows, "api_server").State != Missing || rowByID(rows, "credential_identity").State != Unchecked {
		t.Errorf("refused probe rows: %+v", rows)
	}
}

func TestCredentialIdentity_EKSNeedsTheImpersonatorGroup(t *testing.T) {
	p := Probe{Version: "v1.35.0", UID: "u", User: "arn:aws:sts::1:assumed-role/r/s", Groups: []string{"system:authenticated"}, ExecCommand: "aws-iam-authenticator"}
	r := rowByID(ConnectionRows(p), "credential_identity")
	if r.State != Warn || r.Fix == nil || !strings.Contains(r.Fix.Text, "--kubernetes-groups kubeast:impersonator") {
		t.Errorf("EKS without the group: %+v", r)
	}
	p.Groups = append(p.Groups, "kubeast:impersonator")
	if r := rowByID(ConnectionRows(p), "credential_identity"); r.State != Ok {
		t.Errorf("EKS with the group: %+v", r)
	}
	p = Probe{Version: "v1.35.0", UID: "u", User: "system:serviceaccount:kube-system:kubeast", Groups: []string{"system:serviceaccounts"}}
	if r := rowByID(ConnectionRows(p), "credential_identity"); r.State != Ok {
		t.Errorf("a service account token needs no group: %+v", r)
	}
}

func TestServerVersionNeeds_ResizeBelow135(t *testing.T) {
	if r := ServerVersionRow("v1.34.2", true); r.State != Warn {
		t.Errorf("resize on 1.34: %+v", r)
	}
	if r := ServerVersionRow("v1.34.2", false); r.State != Ok {
		t.Errorf("resize off 1.34: %+v", r)
	}
	if r := ServerVersionRow("v1.28.0", false); !strings.Contains(r.Detail, "1.29") {
		t.Errorf("FlowSchemas note below 1.29: %+v", r)
	}
	if MinorOf("v1.35.2-eks-abc") != 35 || MinorOf("v1.27+") != 27 || MinorOf("junk") != 0 {
		t.Error("MinorOf")
	}
}

var docCanI = regexp.MustCompile(`auth can-i (\w+) (\S+)(?: --subresource=(\S+))? -A --as=(\S+)((?: --as-group=\S+)+)\s+#\s+(yes|no)`)

// The questions the check asks are the docs' Check block's: every can-i line there is a question here with the same verb,
// resource, subresource and expected answer, asked in the doc's group.
func TestSARQuestionsAreTheDocsChecks(t *testing.T) {
	raw, err := os.ReadFile("../../../../docs/cluster-requirements.md")
	if err != nil {
		t.Fatal(err)
	}
	lines := docCanI.FindAllStringSubmatch(string(raw), -1)
	if len(lines) < 4 {
		t.Fatalf("only %d can-i lines found in the docs", len(lines))
	}
	qs := Questions(true, true)
	for _, m := range lines {
		verb, resource, sub, user, groups, want := m[1], m[2], m[3], m[4], m[5], m[6] == "yes"
		if strings.HasPrefix(user, "kubeast:group-check:") {
			continue // the shared-read-check premise, not a row of the check
		}
		found := false
		for _, q := range qs {
			if q.Verb != verb || q.Resource != resource || q.Subresource != sub || q.Want != want {
				continue
			}
			_, qgroups := Subject(q.Role, "c")
			quser, _ := Subject(q.Role, "c")
			ok := quser == user
			for _, g := range strings.Fields(strings.ReplaceAll(groups, "--as-group=", "")) {
				ok = ok && (slices.Contains(qgroups, g))
			}
			if ok {
				found = true
			}
		}
		if !found {
			t.Errorf("the docs ask %s %s %s as %s (%s) = %v and no question does", verb, resource, sub, user, groups, want)
		}
	}
}

func TestGroupsAreWhatTheTransportSends(t *testing.T) {
	_, g := Subject(RoleViewer, "c")
	if !slices.Contains(g, "kubeast:authenticated") || !slices.Contains(g, "kubeast:viewer") || !slices.Contains(g, "system:authenticated") || slices.Contains(g, "kubeast:operator") {
		t.Errorf("viewer groups %v", g)
	}
	if _, g := Subject(RoleOperator, "c"); !slices.Contains(g, "kubeast:operator") {
		t.Errorf("operator groups %v", g)
	}
	if _, g := Subject(RoleAdmin, "c"); !slices.Contains(g, "kubeast:admin") {
		t.Errorf("admin groups %v", g)
	}
	if got := CustomRoleGroup("Ops Team", "c"); got != "kubeast:role:ops-team" {
		t.Errorf("custom role group %q", got)
	}
	if got := CustomRoleGroup("ADMIN", "c"); got != "" {
		t.Errorf("a name that makes a built-in's slug acts as no group, got %q", got)
	}
}

func TestAnswerRow(t *testing.T) {
	qs := Questions(false, false)[:2]
	if r := AnswerRow("x", "c", qs, []Answer{{Allowed: true}, {Allowed: false}}); r.State != Ok {
		t.Errorf("expected answers: %+v", r)
	}
	if r := AnswerRow("x", "c", qs, []Answer{{Allowed: false}, {Allowed: false}}); r.State != Missing || r.Fix == nil {
		t.Errorf("a refused read: %+v", r)
	}
	if r := AnswerRow("x", "c", qs, []Answer{{Allowed: true}, {Allowed: true}}); r.State != Warn {
		t.Errorf("secrets allowed: %+v", r)
	}
	r := AnswerRow("x", "c", qs, []Answer{{Err: "forbidden"}, {Err: "forbidden"}})
	if r.State != Unchecked || !strings.Contains(r.Verify, "auth can-i list pods") {
		t.Errorf("not asked: %+v", r)
	}
}

func TestLogLabelAlternatives_OTLP_Alloy_K8sMonitoring_Unknown(t *testing.T) {
	cfg := LogLabels{Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name"}
	if r := LogLabelsRow(cfg, []string{"k8s_namespace_name", "k8s_pod_name", "k8s_container_name", "x"}); r.State != Ok {
		t.Errorf("present: %+v", r)
	}
	r := LogLabelsRow(cfg, []string{"namespace", "pod", "container", "job"})
	if r.State != Warn || r.Fix == nil || !strings.Contains(r.Fix.Text, "pod: pod") || !strings.Contains(r.Fix.Text, "namespace: namespace") {
		t.Errorf("Alloy names: %+v", r)
	}
	r = LogLabelsRow(cfg, []string{"namespace", "container", "job"})
	if r.Fix == nil || !strings.Contains(r.Fix.Text, "podInMetadata: true") {
		t.Errorf("k8s-monitoring names: %+v", r)
	}
	r = LogLabelsRow(cfg, []string{"foo", "bar"})
	if r.State != Warn || r.Fix != nil {
		t.Errorf("unknown names give no fix: %+v", r)
	}
	if r := LogLabelsRow(cfg, nil); r.State != Unchecked {
		t.Errorf("no streams: %+v", r)
	}
	podless := LogLabels{Namespace: "namespace", Container: "container", PodInMetadata: true}
	if r := LogLabelsRow(podless, []string{"namespace", "container"}); r.State != Ok {
		t.Errorf("podInMetadata does not want a pod label: %+v", r)
	}
}

func TestTraceAttributeMissingSnippet(t *testing.T) {
	r := TraceAttributesRow("k8s.cluster.name", "k8s.namespace.name", "alpha", []string{"service.name", "k8s.namespace.name"})
	if r.State != Warn || r.Fix == nil || !strings.Contains(r.Fix.Text, "key: k8s.cluster.name") || !strings.Contains(r.Fix.Text, "value: alpha") || strings.Contains(r.Fix.Text, "k8sattributes") {
		t.Errorf("cluster attribute missing: %+v", r)
	}
	if r := TraceAttributesRow("k8s.cluster.name", "k8s.namespace.name", "alpha", []string{"k8s.cluster.name", "k8s.namespace.name"}); r.State != Ok || r.Fix != nil {
		t.Errorf("present: %+v", r)
	}
	if r := TraceAttributesRow("a", "b", "v", nil); r.State != Unchecked {
		t.Errorf("none listed: %+v", r)
	}
}

func TestNodeInstanceMatch_NodeIPPort_NodeName_PodIPMismatch(t *testing.T) {
	nodes := []Node{{Name: "ip-10-0-1-5.ec2.internal", IPs: []string{"10.0.1.5"}}}
	for _, in := range []string{"10.0.1.5:9100", "ip-10-0-1-5.ec2.internal", "ip-10-0-1-5"} {
		if r := NodeMatchRow([]string{in}, nodes); r.State != Ok {
			t.Errorf("%s: %+v", in, r)
		}
	}
	r := NodeMatchRow([]string{"172.20.3.3:9100"}, nodes)
	if r.State != Warn || r.Fix == nil || !strings.Contains(r.Fix.Text, "__meta_kubernetes_pod_node_name") {
		t.Errorf("a pod address: %+v", r)
	}
	if r := NodeMatchRow(nil, nodes); r.State != Unchecked {
		t.Errorf("no instances: %+v", r)
	}
}

func TestPresenceQueryReadsEachMetric(t *testing.T) {
	ids := PresenceIDs(true, true)
	q := PresenceQuery(ids)
	for _, want := range []string{"container_cpu_usage_seconds_total", "kube_pod_info", "node_load1", "system_cpu_load_average_1m", "kubelet_volume_stats_used_bytes", "node_total_hourly_cost", "traces_service_graph_request_total", "client_k8s_namespace_name"} {
		if !strings.Contains(q, want) {
			t.Errorf("query lacks %s: %s", want, q)
		}
	}
	if strings.Contains(PresenceQuery(PresenceIDs(false, false)), "opencost") || strings.Contains(PresenceQuery(PresenceIDs(false, false)), "node_total_hourly_cost") {
		t.Error("OpenCost is asked while cost is off")
	}
	if r := PresenceRow(ids, ids); r.State != Ok {
		t.Errorf("all found: %+v", r)
	}
	r := PresenceRow(ids, []string{PresCAdvisor, PresKSM, PresNode, PresVolume, PresOpenCost, PresServiceGraph})
	if r.State != Warn || r.Fix == nil || !strings.Contains(r.Fix.Text, "enable_client_server_prefix") {
		t.Errorf("service graph without namespace dimension: %+v", r)
	}
}

// kubectl reads "services/proxy/<name>" as a Service called that, which `view` allows; the proxy subresource is the one
// a Read group lacks, so the line names the Service and the subresource apart.
func TestViewerProxyVerifyAsksTheProxySubresource(t *testing.T) {
	row := ViewerProxyRow("prometheus", "monitoring", "prom:9090", "fix", false, "")
	for _, want := range []string{"auth can-i get services/prom:9090 --subresource=proxy", "-n monitoring", "--as-group=kubeast:viewer"} {
		if !strings.Contains(row.Verify, want) {
			t.Errorf("verify %q lacks %q", row.Verify, want)
		}
	}
	if strings.Contains(row.Verify, "services/proxy/") || row.State != Missing || row.Store != "prometheus" || row.Fix == nil || row.Fix.Text != "fix" {
		t.Errorf("row %+v", row)
	}
	if r := ViewerProxyRow("loki", "obs", "https:loki:3100", "", true, ""); r.State != Ok || r.Verify != "" {
		t.Errorf("allowed row %+v", r)
	}
}

func TestLocalizeGivesTheKoreanAnchor(t *testing.T) {
	s := []Section{{ID: "rbac", Rows: []Row{{Fix: &Fix{Doc: DocRBAC}}, {Fix: &Fix{Doc: DocTempo}}, {}}}}
	Localize(s)
	if !strings.Contains(s[0].Rows[0].Fix.DocKo, "#1-권한rbac--모든-대상-클러스터") || s[0].Rows[1].Fix.DocKo != DocTempo {
		t.Errorf("%+v %+v", s[0].Rows[0].Fix, s[0].Rows[1].Fix)
	}
}

func TestViewerProxyFixIsTheUnionOfTheExistingRole(t *testing.T) {
	role := &rbacv1.Role{Rules: []rbacv1.PolicyRule{{Resources: []string{"services/proxy"}, ResourceNames: []string{"b:9090", "https:c:443"}}}}
	text := ViewerProxyFix("monitoring", ExistingProxyNames(role), []string{"a:9003"}, true)
	var got rbacv1.Role
	docs := strings.SplitN(text, "---\n", 2)
	if err := yaml.UnmarshalStrict([]byte(docs[0]), &got); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(got.Rules[0].ResourceNames, []string{"a:9003", "b:9090", "https:c:443"}) || got.Namespace != "monitoring" || got.Name != ViewerProxyRoleName {
		t.Errorf("role %+v", got)
	}
	var binding rbacv1.RoleBinding
	if err := yaml.UnmarshalStrict([]byte(docs[1]), &binding); err != nil {
		t.Fatal(err)
	}
	if len(binding.Subjects) != 2 || binding.Subjects[1].Name != "kubeast:investigator" {
		t.Errorf("binding %+v", binding.Subjects)
	}
	if again := ViewerProxyFix("monitoring", []string{"a:9003"}, []string{"a:9003"}, false); strings.Count(again, "a:9003") != 1 {
		t.Errorf("a name already there is not written twice:\n%s", again)
	}
	// two Services of one namespace are one Role holding both, whichever row's fix is applied
	two := ViewerProxyFix("monitoring", nil, []string{"prom:9090", "opencost:9003"}, false)
	if !strings.Contains(two, `"opencost:9003"`) || !strings.Contains(two, `"prom:9090"`) || strings.Count(two, "\nkind: Role\n") != 1 {
		t.Errorf("two wants:\n%s", two)
	}
}

// What the fix means is what the chart renders for the same values (scripts/check-viewer-proxy-fixture.sh renders the
// chart into testdata/viewer-proxy-case.yaml; the labels, which the fix leaves out, are not compared).
func TestViewerProxyFixMeansWhatTheChartRenders(t *testing.T) {
	raw, err := os.ReadFile("testdata/viewer-proxy-case.yaml")
	if err != nil {
		t.Fatal(err)
	}
	docs := strings.SplitN(string(raw), "\n---\n", 2)
	if len(docs) != 2 {
		t.Fatalf("the fixture has %d documents", len(docs))
	}
	fix := strings.SplitN(ViewerProxyFix("monitoring", []string{"prometheus-server:80"}, []string{"opencost:9003"}, true), "---\n", 2)
	var wantRole, gotRole rbacv1.Role
	var wantBinding, gotBinding rbacv1.RoleBinding
	for _, c := range []struct {
		text string
		into interface{}
	}{{docs[0], &wantRole}, {fix[0], &gotRole}, {docs[1], &wantBinding}, {fix[1], &gotBinding}} {
		if err := yaml.Unmarshal([]byte(c.text), c.into); err != nil {
			t.Fatal(err)
		}
	}
	if wantRole.Name != gotRole.Name || wantRole.Namespace != gotRole.Namespace || !slices.Equal(wantRole.Rules[0].ResourceNames, gotRole.Rules[0].ResourceNames) ||
		!slices.Equal(wantRole.Rules[0].Verbs, gotRole.Rules[0].Verbs) || !slices.Equal(wantRole.Rules[0].Resources, gotRole.Rules[0].Resources) {
		t.Errorf("role: chart %+v, fix %+v", wantRole.Rules, gotRole.Rules)
	}
	if wantBinding.RoleRef != gotBinding.RoleRef || len(wantBinding.Subjects) != len(gotBinding.Subjects) {
		t.Fatalf("binding: chart %+v, fix %+v", wantBinding, gotBinding)
	}
	for i := range wantBinding.Subjects {
		if wantBinding.Subjects[i] != gotBinding.Subjects[i] {
			t.Errorf("subject %d: chart %+v, fix %+v", i, wantBinding.Subjects[i], gotBinding.Subjects[i])
		}
	}
}

func TestAlertEngineRows(t *testing.T) {
	qs := Questions(false, true)
	q := qs[len(qs)-1]
	if q.Row != "alert_engine" || q.Verb != "list" || q.Resource != "events" {
		t.Fatalf("question %+v", q)
	}
	if user, groups := Subject(q.Role, "c"); user != "kubeast:alert-engine" || !slices.Equal(groups, []string{"kubeast:alert-engine"}) {
		t.Errorf("subject %s %v", user, groups)
	}
	if r := AlertEngineProxyRow("monitoring", "prometheus:9090", false, ""); r.State != Missing || r.Fix == nil || !strings.Contains(r.Detail, "alertEngine: true") {
		t.Errorf("refused: %+v", r)
	}
	if r := AlertEngineProxyRow("monitoring", "prometheus:9090", true, ""); r.State != Ok {
		t.Errorf("allowed: %+v", r)
	}
	if r := AlertEngineProxyRow("monitoring", "prometheus:9090", false, "forbidden"); r.State != Unchecked || !strings.Contains(r.Verify, "--as=kubeast:alert-engine") {
		t.Errorf("not asked: %+v", r)
	}
}
