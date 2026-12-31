package gitops

import (
	"strings"
	"testing"
)

const (
	testPartOf    = "app.kubernetes.io/part-of"
	testInstance  = "app.kubernetes.io/instance"
	testName      = "app.kubernetes.io/name"
	testManagedBy = "app.kubernetes.io/managed-by"
)

var appCfg = Config{TrackingAnnotation: DefaultTrackingAnnotation, InstanceLabel: "argo-app"}

func appTestObject(annotations, labels map[string]string) Object {
	return Object{Group: "apps", Kind: "Deployment", Namespace: "shop", Name: "web", Annotations: annotations, Labels: labels}
}

// T1: of two neighbouring marks the earlier step wins. (Step 2, the owner's application, is in app_of_test.go.)
func TestAppMarksInOrder(t *testing.T) {
	owner := Owner{Group: "argoproj.io", Kind: "Rollout", Namespace: "shop", Name: "web"}
	self := "self:apps/Deployment:shop/web"
	ofOwner := "own:argoproj.io/Rollout:shop/web"
	helm := map[string]string{"meta.helm.sh/release-name": "rel", "meta.helm.sh/release-namespace": "ns"}
	with := func(tracking string, more map[string]string) map[string]string {
		out := map[string]string{DefaultTrackingAnnotation: tracking}
		for k, v := range more {
			out[k] = v
		}
		return out
	}
	// steps 3 to 5
	for _, tc := range []struct {
		name string
		obj  Object
		want string
		step int
	}{
		{"owner's tracking id over the instance label", appTestObject(with(ofOwner, nil), map[string]string{"argo-app": "lbl"}), "own", 3},
		{"instance label over Helm", appTestObject(helm, map[string]string{"argo-app": "lbl"}), "lbl", 4},
		{"Helm alone", appTestObject(helm, nil), "rel", 5},
	} {
		a, ok := appCfg.MarkedApp(tc.obj, []Owner{owner})
		if !ok || a.Name != tc.want || a.Step != tc.step {
			t.Errorf("%s: %+v %v", tc.name, a, ok)
		}
	}
	// steps 6 to 9
	for _, tc := range []struct {
		name   string
		labels map[string]string
		want   string
		step   int
	}{
		{"Helm's instance over part-of", map[string]string{testManagedBy: "Helm", testInstance: "i", testPartOf: "p"}, "i", 6},
		{"a chart label is Helm's mark too", map[string]string{"helm.sh/chart": "c-1", testInstance: "i", testPartOf: "p"}, "i", 6},
		{"part-of over instance", map[string]string{testInstance: "i", testPartOf: "p", testName: "n"}, "p", 7},
		{"instance over name", map[string]string{testInstance: "i", testName: "n"}, "i", 8},
		{"name", map[string]string{testName: "n"}, "n", 9},
	} {
		a, ok := LabelApp(appTestObject(nil, tc.labels), nil)
		if !ok || a.Name != tc.want || a.Step != tc.step || a.Key != "shop/"+tc.want {
			t.Errorf("%s: %+v %v", tc.name, a, ok)
		}
	}
	if a, ok := appCfg.SelfApp(appTestObject(with(self, helm), map[string]string{"argo-app": "lbl"})); !ok || a.Name != "self" || a.Key != "argocd/self/" || a.Step != 1 {
		t.Errorf("self: %+v %v", a, ok)
	}
	// Helm's mark on the template counts for the object's labels, and the other way round
	if a, _ := LabelApp(appTestObject(nil, map[string]string{testInstance: "i", testPartOf: "p"}), map[string]string{testManagedBy: "Helm"}); a.Step != 6 {
		t.Errorf("Helm's mark on the template: %+v", a)
	}
	if a, _ := LabelApp(appTestObject(nil, map[string]string{"helm.sh/chart": "c"}), map[string]string{testInstance: "i", testPartOf: "p"}); a.Step != 6 {
		t.Errorf("Helm's mark on the object: %+v", a)
	}
}

// T2: the rule does not ask whether the guard is on.
func TestAppWithArgoOff(t *testing.T) {
	obj := appTestObject(map[string]string{DefaultTrackingAnnotation: "a:apps/Deployment:shop/web"}, nil)
	off := Config{}
	if a, ok := off.SelfApp(obj); !ok || a.Name != "a" {
		t.Fatalf("SelfApp: %+v %v", a, ok)
	}
	if r := off.Detect(obj); r.Managed {
		t.Fatalf("Detect with the guard off: %+v", r)
	}
}

// T3: a value of the wrong shape or an empty label is no mark.
func TestAppValueShapes(t *testing.T) {
	for _, bad := range []string{"Upper", strings.Repeat("a", 254), "a_b_c", strings.Repeat("n", 64) + "_app"} {
		obj := appTestObject(map[string]string{DefaultTrackingAnnotation: bad + ":apps/Deployment:shop/web"}, nil)
		if a, ok := appCfg.SelfApp(obj); ok {
			t.Errorf("application name %.20q: %+v", bad, a)
		}
		if r := (Config{Enabled: true, TrackingAnnotation: DefaultTrackingAnnotation}).Detect(obj); !r.Managed {
			t.Errorf("the guard must still see %.20q", bad)
		}
	}
	obj := appTestObject(map[string]string{DefaultTrackingAnnotation: "team_app:apps/Deployment:shop/web"}, nil)
	if _, ok := appCfg.SelfApp(obj); !ok {
		t.Error("<namespace>_<name> is a name")
	}
	for _, helm := range [][2]string{{strings.Repeat("r", 9000), "shop"}, {strings.Repeat("r", 54), "shop"}, {"rel", "Not_A_Namespace"}, {"rel", ""}} {
		obj := appTestObject(map[string]string{"meta.helm.sh/release-name": helm[0], "meta.helm.sh/release-namespace": helm[1]}, nil)
		if a, ok := appCfg.MarkedApp(obj, nil); ok {
			t.Errorf("release %.20q in %q: %+v", helm[0], helm[1], a)
		}
	}
	for _, id := range []string{" id", "id ", "a\tb", strings.Repeat("i", 64)} {
		obj := appTestObject(map[string]string{DefaultTrackingAnnotation: "a:apps/Deployment:shop/web", "argocd.argoproj.io/installation-id": id}, nil)
		if a, ok := appCfg.SelfApp(obj); !ok || a.Name != "a" || a.Installation != "" || a.Key != "argocd/a/" {
			t.Errorf("installation id %q: %+v %v", id, a, ok)
		}
	}
	for _, labels := range []map[string]string{{testPartOf: "", testName: "web"}, {testInstance: "", testName: "web"}, {testInstance: "release-name", testName: "web"}} {
		if a, _ := LabelApp(appTestObject(nil, labels), nil); a.Key != "shop/web" || a.Step != 9 {
			t.Errorf("%v: %+v", labels, a)
		}
	}
	// labels with no value leave the template to answer
	if a, _ := LabelApp(appTestObject(nil, map[string]string{testName: ""}), map[string]string{testName: "tpl"}); a.Name != "tpl" {
		t.Errorf("template: %+v", a)
	}
	if a, ok := LabelApp(appTestObject(nil, map[string]string{testInstance: "release-name", testManagedBy: "Helm"}), nil); ok {
		t.Errorf("an unnamed helm template: %+v", a)
	}
}

// W6, W28: the history Secret of a release, and two keys that must not meet.
func TestAppHelmHistoryAndKeys(t *testing.T) {
	secret := Object{Kind: "Secret", Namespace: "monitoring", Name: "sh.helm.release.v1.mon.v3", Labels: map[string]string{"owner": "helm", "name": "mon"}}
	if a, ok := appCfg.MarkedApp(secret, nil); !ok || a.Key != "monitoring/mon" || a.Source != SourceHelm {
		t.Fatalf("history Secret: %+v %v", a, ok)
	}
	for _, name := range []string{"sh.helm.release.v1.mon.v", "sh.helm.release.v1.other.v3", "mon"} {
		o := secret
		o.Name = name
		if a, ok := appCfg.MarkedApp(o, nil); ok {
			t.Errorf("%s: %+v", name, a)
		}
	}
	argo, _ := appCfg.SelfApp(appTestObject(map[string]string{DefaultTrackingAnnotation: "shop:apps/Deployment:shop/web", "argocd.argoproj.io/installation-id": "web"}, nil))
	helm, _ := appCfg.MarkedApp(appTestObject(map[string]string{"meta.helm.sh/release-name": "web", "meta.helm.sh/release-namespace": "shop"}, nil), nil)
	if argo.Key != "argocd/shop/web" || helm.Key != "shop/web" {
		t.Fatalf("keys %q and %q", argo.Key, helm.Key)
	}
}
