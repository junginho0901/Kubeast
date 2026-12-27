package helm

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/chartutil"
	kubefake "helm.sh/helm/v3/pkg/kube/fake"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage"
	"helm.sh/helm/v3/pkg/storage/driver"
	"k8s.io/client-go/kubernetes/fake"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
)

func testChart(name string, files map[string]string) *chart.Chart {
	c := &chart.Chart{Metadata: &chart.Metadata{APIVersion: "v2", Name: name, Version: "1.0.0"}}
	for path, body := range files {
		c.Templates = append(c.Templates, &chart.File{Name: path, Data: []byte(body)})
	}
	return c
}

func configMap(name string) map[string]string {
	return map[string]string{"templates/cm.yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: " + name + "\ndata:\n  v: {{ .Values.v | quote }}\n"}
}

func declare(parent, child *chart.Chart, condition string) *chart.Chart {
	parent.AddDependency(child)
	parent.Metadata.Dependencies = append(parent.Metadata.Dependencies, &chart.Dependency{Name: child.Name(), Version: "1.0.0", Condition: condition})
	return parent
}

// installStored installs c into the Secrets storage driver, so every later read is a release as stored: the
// memory driver would hand back the object with its subcharts still on it.
func installStored(t *testing.T, c *chart.Chart, vals ...map[string]interface{}) (*Service, *storage.Storage) {
	t.Helper()
	store := storage.Init(driver.NewSecrets(fake.NewSimpleClientset().CoreV1().Secrets(testNS)))
	cfg := &action.Configuration{Releases: store, KubeClient: &kubefake.PrintingKubeClient{Out: io.Discard}, Capabilities: chartutil.DefaultCapabilities, Log: func(string, ...interface{}) {}}
	install := action.NewInstall(cfg)
	install.ReleaseName, install.Namespace = testRelease, testNS
	if _, err := install.Run(c, append(vals, nil)[0]); err != nil {
		t.Fatal(err)
	}
	stored, err := store.Get(testRelease, 1)
	if err != nil || len(stored.Chart.Dependencies()) != 0 {
		t.Fatalf("want a stored release without its subcharts: %v", err)
	}
	svc := &Service{cache: cache.New("", 0, 0, "")}
	svc.configOverride = func(context.Context, string) (*action.Configuration, error) { return cfg, nil }
	return svc, store
}

func assertRefused(t *testing.T, svc *Service, store *storage.Storage, revisions int) {
	t.Helper()
	for name, save := range map[string]func(context.Context, string, string, string, bool, ...int) (*UpgradeResult, error){
		"reveal": svc.UpgradeValues, "masked": svc.UpgradeValuesWithoutReveal,
	} {
		for _, dryRun := range []bool{true, false} {
			res, err := save(identity("admin"), testNS, testRelease, "v: changed\n", dryRun)
			if !errors.Is(err, ErrSubcharts) || res != nil || !strings.Contains(err.Error(), "(child)") {
				t.Fatalf("%s, dryRun %v: %+v, %v", name, dryRun, res, err)
			}
		}
	}
	if h, err := store.History(testRelease); err != nil || len(h) != revisions {
		t.Fatalf("a refused save wrote a revision: %d, %v", len(h), err)
	}
}

// A release does not store its subcharts, so a new render of it would delete what they made.
func TestUpgradeValuesRefusesAReleaseWithSubcharts(t *testing.T) {
	library := testChart("child", map[string]string{"templates/_names.tpl": `{{ define "child.name" }}x{{ end }}`})
	library.Metadata.Type = "library"
	hook := testChart("child", map[string]string{"templates/hook.yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: hook\n  annotations:\n    helm.sh/hook: pre-upgrade\n"})
	undeclared := func(child *chart.Chart) *chart.Chart {
		parent := testChart("parent", configMap("parent-cm"))
		parent.AddDependency(child)
		return parent
	}
	for name, c := range map[string]*chart.Chart{
		"declared":         declare(testChart("parent", configMap("parent-cm")), testChart("child", configMap("child-cm")), ""),
		"undeclared":       undeclared(testChart("child", configMap("child-cm"))),
		"undeclared, hook": undeclared(hook),
		"library":          declare(testChart("parent", configMap("parent-cm")), library, ""),
	} {
		t.Run(name, func(t *testing.T) {
			svc, store := installStored(t, c)
			assertRefused(t, svc, store, 1)
		})
	}
}

// After a failed revision that lost them, the deployed one still has them, and the SDK deletes against that one.
func TestUpgradeValuesLooksAtTheDeployedRevisionToo(t *testing.T) {
	parent := testChart("parent", configMap("parent-cm"))
	parent.AddDependency(testChart("child", configMap("child-cm")))
	svc, store := installStored(t, parent)
	failed, err := store.Get(testRelease, 1)
	if err != nil {
		t.Fatal(err)
	}
	failed.Version, failed.Manifest, failed.Info.Status = 2, "", release.StatusFailed
	if err := store.Create(failed); err != nil {
		t.Fatal(err)
	}
	assertRefused(t, svc, store, 2)
}

func TestUpgradeValuesStillSavesAReleaseWithoutSubcharts(t *testing.T) {
	// a templates/charts directory, and a manifest's Source line kept as data, are not subcharts
	plain := testChart("parent", map[string]string{"templates/charts/cm.yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\ndata:\n  v: {{ .Values.v | quote }}\n  copy: |\n    # Source: parent/charts/child/templates/cm.yaml\n"})
	off := declare(testChart("parent", configMap("parent-cm")), testChart("child", configMap("child-cm")), "child.enabled")
	off.Values = map[string]interface{}{"child": map[string]interface{}{"enabled": false}}
	for name, c := range map[string]*chart.Chart{"no subchart": plain, "subchart turned off": off} {
		t.Run(name, func(t *testing.T) {
			svc, _ := installStored(t, c)
			for _, dryRun := range []bool{true, false} {
				if _, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", dryRun); err != nil {
					t.Fatalf("dryRun %v: %v", dryRun, err)
				}
			}
		})
	}
}

// The page says a values edit will be refused from the release it has read.
func TestTheDetailNamesTheSubcharts(t *testing.T) {
	svc, _ := installStored(t, declare(testChart("parent", configMap("parent-cm")), testChart("child", configMap("child-cm")), ""))
	d, err := svc.GetRelease(identity("admin"), testNS, testRelease)
	if err != nil || len(d.Subcharts) != 1 || d.Subcharts[0] != "child" {
		t.Fatalf("%+v, %v", d, err)
	}
}

// A subchart that is off leaves no trace in the stored chart but its lock: turning it on would save and create nothing.
func TestUpgradeValuesRefusesToTurnOnASubchartThatIsNotStored(t *testing.T) {
	c := declare(testChart("parent", configMap("parent-cm")), testChart("child", configMap("child-cm")), "child.enabled")
	c.Values = map[string]interface{}{"child": map[string]interface{}{"enabled": false}}
	c.Lock = &chart.Lock{Dependencies: []*chart.Dependency{{Name: "child", Version: "1.0.0"}}}
	svc, store := installStored(t, c)
	for _, dryRun := range []bool{true, false} {
		_, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "child:\n  enabled: true\n", dryRun)
		if !errors.Is(err, ErrSubcharts) || !strings.Contains(err.Error(), "subchart child cannot be turned on") {
			t.Fatalf("dryRun %v: want ErrSubcharts naming child, got %v", dryRun, err)
		}
	}
	if _, err := store.Get(testRelease, 2); err == nil {
		t.Fatal("a refused save wrote a revision")
	}
	if _, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\nchild:\n  enabled: false\n", false); err != nil {
		t.Fatalf("a change that leaves it off must save: %v", err)
	}
}

// A condition no value answers leaves a subchart on, so taking away the "false" that turned it off turns it on.
func TestUpgradeValuesRefusesToDropTheValueThatKeptASubchartOff(t *testing.T) {
	c := declare(testChart("parent", configMap("parent-cm")), testChart("child", configMap("child-cm")), "child.enabled")
	c.Lock = &chart.Lock{Dependencies: []*chart.Dependency{{Name: "child", Version: "1.0.0"}}}
	svc, store := installStored(t, c, map[string]interface{}{"child": map[string]interface{}{"enabled": false}})
	_, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", false)
	if !errors.Is(err, ErrSubcharts) || !strings.Contains(err.Error(), "subchart child cannot be turned on") || strings.Contains(err.Error(), "with subcharts") {
		t.Fatalf("want the refusal to turn child on, got %v", err)
	}
	if _, err := store.Get(testRelease, 2); err == nil {
		t.Fatal("a refused save wrote a revision")
	}
}

// Helm reads the merged values: a null takes the chart's "false" away and a text is no answer, so both leave it on.
func TestUpgradeValuesReadsTheConditionAsHelmMergesIt(t *testing.T) {
	for name, save := range map[string]string{
		"enabled: null": "child:\n  enabled: null\n",
		"child: null":   "child: null\n",
		"a text":        "child:\n  enabled: \"true\"\n",
	} {
		t.Run(name, func(t *testing.T) {
			c := declare(testChart("parent", configMap("parent-cm")), testChart("child", configMap("child-cm")), "child.enabled")
			c.Values = map[string]interface{}{"child": map[string]interface{}{"enabled": false}}
			c.Lock = &chart.Lock{Dependencies: []*chart.Dependency{{Name: "child", Version: "1.0.0"}}}
			svc, _ := installStored(t, c)
			if _, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, save, false); !errors.Is(err, ErrSubcharts) {
				t.Fatalf("want ErrSubcharts, got %v", err)
			}
		})
	}
}
