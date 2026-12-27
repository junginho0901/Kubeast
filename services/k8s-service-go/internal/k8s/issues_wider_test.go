package k8s

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func TestSchedulingWhy(t *testing.T) {
	cases := []struct{ in, want string }{
		{"0/5 nodes are available: 3 Insufficient cpu, 2 node(s) had untolerated taint {node-role.kubernetes.io/control-plane: }. preemption: 0/5 nodes are available: 5 Preemption is not helpful for scheduling.",
			"not enough CPU (3 of 5 nodes); taints the pod does not tolerate (2 of 5 nodes)"},
		{"0/3 nodes are available: 1 node(s) didn't match Pod's node affinity/selector, 2 Insufficient memory.", "not enough memory (2 of 3 nodes); node selector or affinity does not match (1 of 3 nodes)"},
		{"0/2 nodes are available: 2 node(s) had untolerated taint {a: b}, {c: d}.", "taints the pod does not tolerate (2 of 2 nodes)"},
		{"0/4 nodes are available: 4 something new the scheduler says.", ""},
		// kube-scheduler v1.37 wording (README "Scheduler messages")
		{"0/5 nodes are available: 2 Insufficient cpu, 3 Too many pods.", "node pod limit reached (3 of 5 nodes); not enough CPU (2 of 5 nodes)"},
		{"0/3 nodes are available: 3 node(s) didn't satisfy existing pods anti-affinity rules.", "anti-affinity rules of pods already there (3 of 3 nodes)"},
		{"0/3 nodes are available: 3 node(s) didn't match pod anti-affinity rules.", "pod anti-affinity rules (3 of 3 nodes)"},
		{"0/3 nodes are available: 1 node(s) didn't match PersistentVolume's node affinity, 2 node(s) were unschedulable.", "node cordoned (2 of 3 nodes); volume is bound to other nodes (1 of 3 nodes)"},
		// a PreFilter reason has no count and holds for every node
		{"0/5 nodes are available: pod has unbound immediate PersistentVolumeClaims. preemption: 0/5 nodes are available: 5 Preemption is not helpful for scheduling.", "claim not bound (5 of 5 nodes)"},
		// a part it does not read stays as written beside the parts it does
		{"0/5 nodes are available: 3 Insufficient cpu, 2 node(s) had a new problem.", "not enough CPU (3 of 5 nodes); node(s) had a new problem (2 of 5 nodes)"},
		{"pod has unbound immediate PersistentVolumeClaims", ""},
		{"", ""},
	}
	for _, c := range cases {
		if got := schedulingWhy(c.in); got != c.want {
			t.Errorf("schedulingWhy(%q)\n got %q\nwant %q", c.in, got, c.want)
		}
	}
}

func TestSchedulingNotes_OnlyPendingUnschedulablePodsAreEnriched(t *testing.T) {
	pending := corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "p"}, Status: corev1.PodStatus{Phase: corev1.PodPending,
		Conditions: []corev1.PodCondition{{Type: corev1.PodScheduled, Status: corev1.ConditionFalse, Reason: corev1.PodReasonUnschedulable, Message: "0/2 nodes are available: 2 Insufficient cpu."}}}}
	running := corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "r"}, Status: corev1.PodStatus{Phase: corev1.PodRunning}}
	n := &schedulingNotes{}
	n.pod(&pending)
	n.pod(&running)
	issues := []Issue{{ID: "Pod/a/p", Kind: "Pod", Reason: "Phase Pending"}, {ID: "Pod/a/r", Kind: "Pod", Reason: "Ready 0/1"}}
	n.apply(issues)
	if issues[0].Topic != TopicScheduling || !strings.HasPrefix(issues[0].Reason, "Unschedulable: not enough CPU (2 of 2 nodes)") {
		t.Fatalf("pending row = %+v", issues[0])
	}
	if issues[1].Topic != "" || issues[1].Reason != "Ready 0/1" {
		t.Fatalf("running row changed: %+v", issues[1])
	}
}

func stuck(name string, spec corev1.PodSpec) *corev1.Pod {
	return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: name}, Spec: spec, Status: corev1.PodStatus{Phase: corev1.PodPending}}
}

func TestWantedRefs_FindsWhatAStuckPodNamesAndSkipsOptionalOnes(t *testing.T) {
	yes := true
	w := newWantedRefs()
	w.pod(stuck("p1", corev1.PodSpec{
		ServiceAccountName: "robot",
		ImagePullSecrets:   []corev1.LocalObjectReference{{Name: "pull"}},
		Volumes: []corev1.Volume{
			{Name: "c", VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: "cfg"}}}},
			{Name: "o", VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: "opt"}, Optional: &yes}}},
			{Name: "d", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "data"}}},
		},
		Containers: []corev1.Container{{Name: "c", EnvFrom: []corev1.EnvFromSource{{SecretRef: &corev1.SecretEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: "sec"}}}},
			Env: []corev1.EnvVar{{Name: "X", ValueFrom: &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: "sec"}, Key: "k", Optional: &yes}}}}}},
	}))
	healthy := stuck("p2", corev1.PodSpec{Volumes: []corev1.Volume{{Name: "c", VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: "ignored"}}}}}})
	healthy.Status.Phase = corev1.PodRunning
	w.pod(healthy)
	var asked []string
	issues, notRead := w.missing(func(ns, resource string) (map[string]bool, error) {
		asked = append(asked, resource)
		if resource == "persistentvolumeclaims" {
			return map[string]bool{"data": true}, nil
		}
		if resource == "serviceaccounts" {
			return nil, errors.New("forbidden")
		}
		return map[string]bool{}, nil
	})
	var names []string
	for _, is := range issues {
		names = append(names, is.Name)
		if is.Kind != kindMissingReference || is.Severity != severityCritical || is.Topic != TopicMissingRef || !strings.Contains(is.Message, "pod p1") {
			t.Errorf("row = %+v", is)
		}
	}
	if got := strings.Join(names, ","); got != "ConfigMap/cfg,Secret/sec" {
		t.Fatalf("missing = %s", got)
	}
	if len(notRead) != 1 || !strings.Contains(notRead[0], "serviceaccounts in a") {
		t.Fatalf("notRead = %v", notRead)
	}
}

// The kubelet pulls on without a pull secret it cannot read: a missing one counts only for a pod whose pull failed.
func TestWantedRefs_APullSecretCountsOnlyForAPodWhosePullFailed(t *testing.T) {
	spec := corev1.PodSpec{ImagePullSecrets: []corev1.LocalObjectReference{{Name: "old-regcred"}}}
	notYet := stuck("cpu-bound", spec)
	notYet.Status.Conditions = []corev1.PodCondition{{Type: corev1.PodScheduled, Status: corev1.ConditionFalse, Reason: corev1.PodReasonUnschedulable}}
	failed := stuck("pull-failed", spec)
	failed.Status.Phase = corev1.PodRunning
	failed.Status.ContainerStatuses = []corev1.ContainerStatus{{State: corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "ImagePullBackOff"}}}}
	none := func(string, string) (map[string]bool, error) { return map[string]bool{}, nil }

	w := newWantedRefs()
	w.pod(notYet)
	if issues, _ := w.missing(none); len(issues) != 0 {
		t.Fatalf("a Pending pod that never tried to pull gave rows: %+v", issues)
	}
	w = newWantedRefs()
	w.pod(failed)
	issues, _ := w.missing(none)
	if len(issues) != 1 || issues[0].Name != "Secret/old-regcred" {
		t.Fatalf("a failed pull gave %+v", issues)
	}
}

func TestWantedRefs_LooksInAtMostThirtyNamespaces(t *testing.T) {
	w := newWantedRefs()
	for i := 0; i < 35; i++ {
		p := stuck("p", corev1.PodSpec{Volumes: []corev1.Volume{{VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: "c"}}}}}})
		p.Namespace = "ns" + string(rune('A'+i))
		w.pod(p)
	}
	looked := 0
	_, notRead := w.missing(func(string, string) (map[string]bool, error) { looked++; return map[string]bool{"c": true}, nil })
	if looked != widerMaxNamespaces || len(notRead) != 1 {
		t.Fatalf("looked %d, notRead %v", looked, notRead)
	}
}

func hpaRow(ns, name, kind, target string) map[string]interface{} {
	return map[string]interface{}{"namespace": ns, "name": name, "target_ref_kind": kind, "target_ref_name": target}
}

func TestHPATargetIssues(t *testing.T) {
	deployments := []map[string]interface{}{{"namespace": "a", "name": "web"}}
	hpas := []map[string]interface{}{hpaRow("a", "h1", "Deployment", "web"), hpaRow("a", "h2", "Deployment", "gone"), hpaRow("a", "h3", "Rollout", "x"), hpaRow("a", "h4", "StatefulSet", "db")}
	got := hpaTargetIssues(hpas, deployments, nil, true, true)
	if len(got) != 2 || got[0].Name != "HorizontalPodAutoscaler/h2" || got[1].Name != "HorizontalPodAutoscaler/h4" {
		t.Fatalf("got %+v", got)
	}
	if got := hpaTargetIssues(hpas, deployments, nil, false, false); len(got) != 0 {
		t.Fatalf("lists not read whole still judged: %+v", got)
	}
}

func TestIngressBackendIssues(t *testing.T) {
	ings := []map[string]interface{}{
		{"namespace": "a", "name": "ok", "backends": []string{"web"}},
		{"namespace": "a", "name": "bad", "backends": []string{"web", "gone"}},
		{"namespace": "b", "name": "unread", "backends": []string{"x"}},
	}
	got := ingressBackendIssues(ings, map[string]map[string]bool{"a": {"web": true}})
	if len(got) != 1 || got[0].Name != "Ingress/bad" || !strings.Contains(got[0].Message, "gone") {
		t.Fatalf("got %+v", got)
	}
}

func operatorObj(apiVersion, kind, name string, status map[string]interface{}) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]interface{}{"apiVersion": apiVersion, "kind": kind,
		"metadata": map[string]interface{}{"namespace": "a", "name": name}, "status": status}}
}

func conds(typ, status, reason string) []interface{} {
	return []interface{}{map[string]interface{}{"type": typ, "status": status, "reason": reason, "message": "m"}}
}

func TestOperatorIssue(t *testing.T) {
	kinds := map[string]operatorKind{}
	for _, k := range operatorKinds {
		kinds[k.kind] = k
	}
	cases := []struct {
		name string
		kind string
		u    *unstructured.Unstructured
		bad  bool
	}{
		{"cert not ready", "Certificate", operatorObj("cert-manager.io/v1", "Certificate", "c", map[string]interface{}{"conditions": conds("Ready", "False", "Failed")}), true},
		{"cert issuing", "Certificate", operatorObj("cert-manager.io/v1", "Certificate", "c", map[string]interface{}{"conditions": conds("Ready", "Unknown", "Issuing")}), false},
		{"cert ready", "Certificate", operatorObj("cert-manager.io/v1", "Certificate", "c", map[string]interface{}{"conditions": conds("Ready", "True", "Ready")}), false},
		{"app degraded", "Application", operatorObj("argoproj.io/v1alpha1", "Application", "x", map[string]interface{}{"health": map[string]interface{}{"status": "Degraded"}}), true},
		{"app progressing", "Application", operatorObj("argoproj.io/v1alpha1", "Application", "x", map[string]interface{}{"health": map[string]interface{}{"status": "Progressing"}}), false},
		{"gateway not accepted", "Gateway", operatorObj("gateway.networking.k8s.io/v1", "Gateway", "g", map[string]interface{}{"conditions": conds("Accepted", "False", "Invalid")}), true},
		{"route unresolved", "HTTPRoute", operatorObj("gateway.networking.k8s.io/v1", "HTTPRoute", "r", map[string]interface{}{"parents": []interface{}{map[string]interface{}{"conditions": conds("ResolvedRefs", "False", "BackendNotFound")}}}), true},
		{"route partially invalid", "HTTPRoute", operatorObj("gateway.networking.k8s.io/v1", "HTTPRoute", "r", map[string]interface{}{"parents": []interface{}{map[string]interface{}{"conditions": conds("PartiallyInvalid", "True", "UnsupportedValue")}}}), true},
		{"route not partially invalid", "HTTPRoute", operatorObj("gateway.networking.k8s.io/v1", "HTTPRoute", "r", map[string]interface{}{"parents": []interface{}{map[string]interface{}{"conditions": conds("PartiallyInvalid", "False", "Accepted")}}}), false},
		{"route fine", "HTTPRoute", operatorObj("gateway.networking.k8s.io/v1", "HTTPRoute", "r", map[string]interface{}{"parents": []interface{}{map[string]interface{}{"conditions": conds("Accepted", "True", "Accepted")}}}), false},
		{"no status yet", "ScaledObject", operatorObj("keda.sh/v1alpha1", "ScaledObject", "s", nil), false},
		{"keda not ready", "ScaledObject", operatorObj("keda.sh/v1alpha1", "ScaledObject", "s", map[string]interface{}{"conditions": conds("Ready", "False", "ScaleTargetNotFound")}), true},
	}
	for _, c := range cases {
		is, bad := operatorIssue(kinds[c.kind], c.u, time.Now())
		if bad != c.bad {
			t.Errorf("%s: bad = %v", c.name, bad)
			continue
		}
		if bad && (is.Kind != c.kind || is.Topic != TopicCondition || is.APIVersion == "" || is.Severity != severityWarning) {
			t.Errorf("%s: row = %+v", c.name, is)
		}
	}
}

// An operator row and a Warning event about the same object are one row, not two.
func TestOperatorRowAndItsWarningEventAreOneRow(t *testing.T) {
	var cert operatorKind
	for _, k := range operatorKinds {
		if k.kind == "Certificate" {
			cert = k
		}
	}
	u := operatorObj("cert-manager.io/v1", "Certificate", "web", map[string]interface{}{"conditions": conds("Ready", "False", "Failed")})
	u.SetNamespace("a")
	row, bad := operatorIssue(cert, u, time.Now())
	if !bad {
		t.Fatal("not bad")
	}
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	events := []map[string]interface{}{{
		"type": "Warning", "last_timestamp": now.Add(-time.Minute).Format(time.RFC3339), "reason": "Failed", "message": "issuer not found", "count": 3,
		"involved_object": map[string]interface{}{"kind": "Certificate", "api_version": "cert-manager.io/v1", "namespace": "a", "name": "web"},
	}}
	out := mergeEvents([]Issue{row}, events, now, time.Hour)
	if len(out) != 1 {
		t.Fatalf("rows = %d, want 1: %+v", len(out), out)
	}
	if out[0].Events != 3 || out[0].LastSeen == "" {
		t.Errorf("the event was not attached: %+v", out[0])
	}
}

// A kind with more than widerMaxObjects objects is not read past them: no page beyond the cap is asked for.
func TestOperatorPages_StopAskingAtTheCap(t *testing.T) {
	var cert operatorKind
	for _, k := range operatorKinds {
		if k.kind == "Certificate" {
			cert = k
		}
	}
	pages := 0
	list := func(o metav1.ListOptions) (*unstructured.UnstructuredList, error) {
		pages++
		l := &unstructured.UnstructuredList{}
		for i := 0; i < workloadChunk; i++ {
			l.Items = append(l.Items, *operatorObj("cert-manager.io/v1", "Certificate", "c", map[string]interface{}{"conditions": conds("Ready", "True", "Ready")}))
		}
		l.SetContinue("more")
		return l, nil
	}
	if _, cut, err := operatorPages(context.Background(), cert, time.Now(), list); err != nil || !cut {
		t.Fatalf("err = %v cut = %v", err, cut)
	}
	if want := widerMaxObjects / workloadChunk; pages != want {
		t.Fatalf("pages asked = %d, want %d", pages, want)
	}
}

// A namespace whose Services could not be read is asked once however many Ingresses it has, and named once.
func TestIngressServices_ARefusedNamespaceIsAskedOnce(t *testing.T) {
	ing := func(ns, name string) map[string]interface{} {
		return map[string]interface{}{"namespace": ns, "name": name, "backends": []string{"web"}}
	}
	asked := map[string]int{}
	services, refused, why, _ := ingressServices([]map[string]interface{}{ing("a", "i1"), ing("a", "i2"), ing("a", "i3"), ing("b", "i4")}, func(ns string) (map[string]bool, error) {
		asked[ns]++
		if ns == "a" {
			return nil, errors.New("forbidden")
		}
		return map[string]bool{"web": true}, nil
	})
	if asked["a"] != 1 || asked["b"] != 1 || len(refused) != 1 || refused[0] != "a" || why == "" || services["b"]["web"] != true || services["a"] != nil {
		t.Fatalf("asked %v refused %v why %q services %v", asked, refused, why, services)
	}
}

// A Certificate that is being issued (first time or renewal) reads Ready=False and Issuing=True: no row.
func TestOperatorIssue_CertificateBeingIssuedIsNotAFault(t *testing.T) {
	var cert operatorKind
	for _, k := range operatorKinds {
		if k.kind == "Certificate" {
			cert = k
		}
	}
	both := append(conds("Ready", "False", "DoesNotExist"), conds("Issuing", "True", "DoesNotExist")...)
	if _, bad := operatorIssue(cert, operatorObj("cert-manager.io/v1", "Certificate", "c", map[string]interface{}{"conditions": both}), time.Now()); bad {
		t.Error("a Certificate being issued gave a row")
	}
	if _, bad := operatorIssue(cert, operatorObj("cert-manager.io/v1", "Certificate", "c", map[string]interface{}{"conditions": conds("Ready", "False", "Failed")}), time.Now()); !bad {
		t.Error("a failed Certificate gave no row")
	}
}

// A limited grant refused an operator kind's list in a namespace: that is said, not a silent none.
func TestOperatorScoped_ARefusedNamespaceIsNamed(t *testing.T) {
	forbidden := apierrors.NewForbidden(schema.GroupResource{Group: "cert-manager.io", Resource: "certificates"}, "", errors.New("no list"))
	found, notRead, err := operatorScoped([]string{"a", "b"}, func(ns string) ([]Issue, error) {
		if ns == "b" {
			return nil, forbidden
		}
		return []Issue{{ID: "x", Name: "x"}}, nil
	})
	if err != nil || len(found) != 1 || !strings.Contains(notRead, "b") {
		t.Fatalf("found %v notRead %q err %v", found, notRead, err)
	}
	if _, notRead, _ := operatorScoped([]string{"a"}, func(string) ([]Issue, error) { return nil, nil }); notRead != "" {
		t.Errorf("nothing refused but notRead = %q", notRead)
	}
}

func TestAssignTopics(t *testing.T) {
	issues := []Issue{{Kind: "Node"}, {Kind: "PersistentVolumeClaim"}, {Kind: "Pod"}, {Kind: "Collector"}, {Kind: "Pod", Topic: TopicScheduling}}
	assignTopics(issues)
	want := []string{TopicNode, TopicStorage, TopicWorkload, "", TopicScheduling}
	for i, w := range want {
		if issues[i].Topic != w {
			t.Errorf("row %d topic = %q, want %q", i, issues[i].Topic, w)
		}
	}
}

// off: no row carries a topic and no row of the wider kinds exists — the JSON of a row is what it was.
func TestWiderOff_NoTopicInTheRows(t *testing.T) {
	t.Setenv("ISSUES_WIDER", "")
	if IssuesWiderOn() {
		t.Fatal("on without the switch")
	}
	rows := issuesFromPods([]map[string]interface{}{{"namespace": "a", "name": "p", "phase": "Pending"}}, IssuesOptions{})
	for _, r := range rows {
		if r.Topic != "" {
			t.Fatalf("topic on a row with the switch off: %+v", r)
		}
	}
}

// Issuing=True is not a pass for ever: past certIssuingGrace a Certificate still not Ready is a row.
func TestOperatorIssue_CertificateIssuingForTooLongIsAFault(t *testing.T) {
	var cert operatorKind
	for _, k := range operatorKinds {
		if k.kind == "Certificate" {
			cert = k
		}
	}
	issuing := func(since time.Duration) *unstructured.Unstructured {
		c := []interface{}{
			map[string]interface{}{"type": "Ready", "status": "False", "reason": "DoesNotExist", "message": "waiting"},
			map[string]interface{}{"type": "Issuing", "status": "True", "lastTransitionTime": time.Now().Add(-since).UTC().Format(time.RFC3339)},
		}
		return operatorObj("cert-manager.io/v1", "Certificate", "c", map[string]interface{}{"conditions": c})
	}
	if _, bad := operatorIssue(cert, issuing(5*time.Minute), time.Now()); bad {
		t.Error("a Certificate issuing for 5 minutes gave a row")
	}
	is, bad := operatorIssue(cert, issuing(3*time.Hour), time.Now())
	if !bad || is.Reason != "IssuingStuck" || !strings.Contains(is.Message, "issuing for 3h0m0s") || !strings.Contains(is.Message, "waiting") {
		t.Errorf("a Certificate issuing for 3 hours: %+v %v", is, bad)
	}
}

// Ingresses in more namespaces than widerMaxNamespaces: the ones past it are counted, not silently left.
func TestIngressServices_NamespacesPastTheCapAreCounted(t *testing.T) {
	var ings []map[string]interface{}
	for i := 0; i < widerMaxNamespaces+3; i++ {
		ns := fmt.Sprintf("ns-%02d", i)
		ings = append(ings, map[string]interface{}{"namespace": ns, "name": "i1", "backends": []string{"web"}}, map[string]interface{}{"namespace": ns, "name": "i2", "backends": []string{"web"}})
	}
	_, _, _, skipped := ingressServices(ings, func(string) (map[string]bool, error) { return nil, nil })
	if skipped != 3 {
		t.Fatalf("skipped = %d, want 3", skipped)
	}
}

// A message of Korean text is cut on a letter, not in the middle of one.
func TestOperatorIssue_LongMessageIsCutOnACharacter(t *testing.T) {
	kinds := map[string]operatorKind{}
	for _, k := range operatorKinds {
		kinds[k.kind] = k
	}
	app := operatorObj("argoproj.io/v1alpha1", "Application", "a", map[string]interface{}{"health": map[string]interface{}{"status": "Degraded", "message": strings.Repeat("가", 200)}})
	is, bad := operatorIssue(kinds["Application"], app, time.Now())
	if !bad || !utf8.ValidString(is.Message) || !strings.HasSuffix(is.Message, "...") {
		t.Fatalf("message %q valid=%v", is.Message, utf8.ValidString(is.Message))
	}
}

// Two resources the same nodes lack are two counts, each at most the nodes there are; a count of one reason is never
// added to another's.
func TestSchedulingWhy_EachMissingResourceIsItsOwnCount(t *testing.T) {
	for in, want := range map[string]string{
		"0/5 nodes are available: 3 Insufficient vendor/a, 3 Insufficient vendor/b, 2 node(s) had untolerated taint {x: y}.": "not enough vendor/a (3 of 5 nodes); not enough vendor/b (3 of 5 nodes); taints the pod does not tolerate (2 of 5 nodes)",
		"0/5 nodes are available: 5 Insufficient vendor/a, 5 Insufficient vendor/b.":                                         "not enough vendor/a (5 of 5 nodes); not enough vendor/b (5 of 5 nodes)",
		"0/5 nodes are available: 2 Insufficient vendor/a, 1 Insufficient vendor/a.":                                         "not enough vendor/a (3 of 5 nodes)",
	} {
		if got := schedulingWhy(in); got != want {
			t.Errorf("%s\n got %q\nwant %q", in, got, want)
		}
	}
}
