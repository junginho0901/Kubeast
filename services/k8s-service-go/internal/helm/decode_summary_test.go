package helm

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/release"
	helmtime "helm.sh/helm/v3/pkg/time"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// wholeReleaseSummary is DecodeReleaseSecret as it was: the whole release decoded, then its summary.
func wholeReleaseSummary(secret *corev1.Secret) (*ReleaseSummary, error) {
	raw, ok := secret.Data["release"]
	if !ok {
		return nil, fmt.Errorf("secret %s/%s has no 'release' key", secret.Namespace, secret.Name)
	}
	rel, err := decodeReleaseData(raw)
	if err != nil {
		return nil, fmt.Errorf("decode release %s/%s: %w", secret.Namespace, secret.Name, err)
	}
	s := toSummary(rel)
	return &s, nil
}

func releaseSecretOf(data []byte) *corev1.Secret {
	return &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "sh.helm.release.v1.shop.v3", Namespace: apiNS}, Type: SecretType,
		Data: map[string][]byte{"release": data}}
}

func encodedJSON(t *testing.T, js string, gzipped bool) []byte {
	t.Helper()
	b := []byte(js)
	if gzipped {
		var buf bytes.Buffer
		gz := gzip.NewWriter(&buf)
		if _, err := gz.Write(b); err != nil {
			t.Fatal(err)
		}
		if err := gz.Close(); err != nil {
			t.Fatal(err)
		}
		b = buf.Bytes()
	}
	return []byte(base64.StdEncoding.EncodeToString(b))
}

func chartWithFiles(n int) *chart.Chart {
	c := &chart.Chart{
		Metadata: &chart.Metadata{APIVersion: "v2", Name: "shop-chart", Version: "1.2.3", AppVersion: "2.0", Description: "a shop"},
		Lock:     &chart.Lock{Generated: time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), Digest: "sha256:0"},
		Values:   map[string]interface{}{"image": map[string]interface{}{"tag": "2.0"}},
		Schema:   []byte(`{"type":"object"}`),
		Files:    []*chart.File{{Name: "README.md", Data: []byte("# shop\n")}},
	}
	for i := 0; i < n; i++ {
		c.Templates = append(c.Templates, &chart.File{Name: fmt.Sprintf("templates/t%03d.yaml", i),
			Data: []byte(fmt.Sprintf("kind: ConfigMap\nmetadata:\n  name: t%03d\ndata:\n  v: %q\n", i, strings.Repeat("x", 512)))})
		c.Values[fmt.Sprintf("key%03d", i)] = map[string]interface{}{"on": i%2 == 0, "n": i}
	}
	return c
}

func wholeRevision(version int, status release.Status, files int) *release.Release {
	r := revisionOf("shop", version, status)
	r.Chart = chartWithFiles(files)
	r.Info.Notes = "Visit http://shop.example/\n"
	r.Hooks = []*release.Hook{{Name: "shop-migrate", Kind: "Job", Path: "shop/templates/migrate.yaml", Manifest: "kind: Job\n",
		Events: []release.HookEvent{release.HookPreUpgrade}, Weight: -5, DeletePolicies: []release.HookDeletePolicy{release.HookBeforeHookCreation},
		LastRun: release.HookExecution{StartedAt: helmtime.Date(2026, 11, 1, 0, 0, 1, 0, time.UTC), Phase: release.HookPhaseSucceeded}}}
	r.Config = map[string]interface{}{"replicas": version, "image": map[string]interface{}{"tag": "2.1"}, "list": []interface{}{"a", 1.5, nil}}
	return r
}

func summaryJSON(t *testing.T, s *ReleaseSummary) string {
	t.Helper()
	b, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// Every shape of a release Secret gives the stream the summary, or the failure, that decoding the whole release gave.
func TestReleaseEventSummaryIsTheWholeReleasesSummary(t *testing.T) {
	type releaseCase struct {
		name string
		data []byte
	}
	var cases []releaseCase
	add := func(name string, r *release.Release) {
		cases = append(cases, releaseCase{name, encodeRelease(t, r)})
	}
	add("a revision as helm upgrade writes it", wholeRevision(3, release.StatusDeployed, 40))
	for _, status := range []release.Status{release.StatusUnknown, release.StatusUninstalled, release.StatusSuperseded, release.StatusFailed,
		release.StatusUninstalling, release.StatusPendingInstall, release.StatusPendingUpgrade, release.StatusPendingRollback} {
		add("status "+status.String(), wholeRevision(4, status, 2))
	}
	r := wholeRevision(5, release.StatusDeployed, 1)
	r.Info.LastDeployed = helmtime.Time{}
	add("no last deployed, so the first", r)
	r = wholeRevision(6, release.StatusUninstalled, 1)
	r.Info.FirstDeployed, r.Info.LastDeployed, r.Info.Deleted = helmtime.Time{}, helmtime.Time{}, helmtime.Date(2026, 11, 2, 0, 0, 0, 0, time.UTC)
	add("no times but its deletion", r)
	r = wholeRevision(7, release.StatusDeployed, 1)
	r.Info = nil
	add("no info", r)
	r = wholeRevision(8, release.StatusDeployed, 1)
	r.Chart = nil
	add("no chart", r)
	r = wholeRevision(9, release.StatusDeployed, 1)
	r.Chart.Metadata = nil
	add("a chart without metadata", r)
	r = wholeRevision(10, release.StatusDeployed, 1)
	r.Chart.Metadata.AppVersion, r.Name, r.Namespace = "", "other", "elsewhere"
	add("no app version, and a name and namespace not the Secret's", r)
	add("a revision of nothing but its version", &release.Release{Version: 11})

	raw := func(name, js string, gzipped bool) {
		cases = append(cases, releaseCase{name, encodedJSON(t, js, gzipped)})
	}
	raw("JSON without gzip", `{"name":"shop","namespace":"apps","version":12,"info":{"status":"deployed","last_deployed":"2026-11-01T09:00:00.5+09:00"},"chart":{"metadata":{"name":"c","version":"0.1.0"},"templates":[{"name":"t","data":"eA=="}]},"manifest":"kind: X\n"}`, false)
	raw("null info and chart", `{"name":"shop","version":13,"info":null,"chart":null}`, true)
	raw("empty info and chart", `{"name":"shop","version":14,"info":{},"chart":{}}`, true)
	raw("null metadata", `{"name":"shop","version":15,"chart":{"metadata":null,"values":{"a":1}}}`, true)
	raw("member names in other capitals", `{"NAME":"shop","Namespace":"apps","Version":16,"Info":{"Status":"failed"},"CHART":{"Metadata":{"Name":"c","VERSION":"2"}}}`, true)
	raw("members Helm does not write", `{"name":"shop","version":17,"labels":{"a":"b"},"extra":[1,{"x":null}],"info":{"status":"deployed","resources":null}}`, true)
	raw("escaped text", `{"name":"sh\u006fp","version":18,"info":{"status":"deployed","description":"naïve “quoted” \u003cb\u003e"},"chart":{"metadata":{"name":"c\"d","version":"1"}}}`, true)
	raw("not JSON", `kind: Release`, true)
	raw("cut JSON", `{"name":"shop","version":19,"chart":{"metadata":{"name":"c"`, true)
	raw("a JSON array", `[{"name":"shop"}]`, true)
	raw("a version that is text", `{"name":"shop","version":"20"}`, true)
	raw("an info that is not an object", `{"name":"shop","version":21,"info":"deployed"}`, true)
	raw("a metadata that is not an object", `{"name":"shop","version":22,"chart":{"metadata":[]}}`, true)
	raw("a time that is not one", `{"name":"shop","version":23,"info":{"status":"deployed","last_deployed":"yesterday"}}`, true)
	cases = append(cases,
		releaseCase{"not base64", []byte("not-valid-base64-!!!")},
		releaseCase{"gzip that does not read", []byte(base64.StdEncoding.EncodeToString(append([]byte{0x1f, 0x8b, 0x08}, "broken"...)))},
	)

	failures := 0
	for _, c := range cases {
		secret := releaseSecretOf(c.data)
		got, err := DecodeReleaseSecret(secret)
		want, wantErr := wholeReleaseSummary(secret)
		if (err == nil) != (wantErr == nil) {
			t.Errorf("%s: error %v, decoding the whole release %v", c.name, err, wantErr)
			continue
		}
		if err != nil {
			failures++
			continue
		}
		if summaryJSON(t, got) != summaryJSON(t, want) || !reflect.DeepEqual(got, want) {
			t.Errorf("%s:\n%s\nthe whole release's\n%s", c.name, summaryJSON(t, got), summaryJSON(t, want))
		}
	}
	if failures != 9 {
		t.Errorf("%d cases failed in both, want the 9 that do not decode", failures)
	}
	noKey := releaseSecretOf(nil)
	delete(noKey.Data, "release")
	if _, err := DecodeReleaseSecret(noKey); err == nil {
		t.Error("a Secret without the release decoded")
	}
}

// What the stream decodes for a release event does not grow with the chart's files and values, as the whole release did.
func TestReleaseEventDecodeDoesNotGrowWithTheChartsFiles(t *testing.T) {
	allocs := func(files int) (summary, whole float64) {
		secret := releaseSecretOf(encodeRelease(t, wholeRevision(3, release.StatusDeployed, files)))
		data := secret.Data["release"]
		text := testing.AllocsPerRun(20, func() {
			if _, err := releaseJSON(data); err != nil {
				t.Fatal(err)
			}
		})
		summary = testing.AllocsPerRun(20, func() {
			if _, err := DecodeReleaseSecret(secret); err != nil {
				t.Fatal(err)
			}
		}) - text
		whole = testing.AllocsPerRun(20, func() {
			if _, err := wholeReleaseSummary(secret); err != nil {
				t.Fatal(err)
			}
		}) - text
		return summary, whole
	}
	fewSummary, fewWhole := allocs(10)
	manySummary, manyWhole := allocs(400)
	t.Logf("allocations past the release's text, 10 and 400 chart files: summary %.0f and %.0f, whole release %.0f and %.0f", fewSummary, manySummary, fewWhole, manyWhole)
	if manySummary-fewSummary > 16 {
		t.Errorf("past the release's text, the summary took %.0f allocations with 10 chart files and %.0f with 400", fewSummary, manySummary)
	}
	if manyWhole-fewWhole < 390 {
		t.Errorf("the whole release took %.0f allocations with 10 chart files and %.0f with 400: the test cannot tell", fewWhole, manyWhole)
	}
}
