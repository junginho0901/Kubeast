package helm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"testing"

	"helm.sh/helm/v3/pkg/release"
)

type addsSidecar struct{}

func (addsSidecar) Run(in *bytes.Buffer) (*bytes.Buffer, error) {
	in.WriteString("---\napiVersion: v1\nkind: Service\nmetadata:\n  name: added\n")
	return in, nil
}

// installPostRendered installs a release whose manifest holds a resource its stored chart does not render.
func installPostRendered(t *testing.T) (*Service, func() []*release.Release) {
	t.Helper()
	svc, store := installStored(t, testChart("parent", configMap("parent-cm")))
	rel, err := store.Get(testRelease, 1)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := addsSidecar{}.Run(bytes.NewBufferString(rel.Manifest))
	rel.Manifest = b.String()
	if err := store.Update(rel); err != nil {
		t.Fatal(err)
	}
	return svc, func() []*release.Release {
		h, err := store.History(testRelease)
		if err != nil {
			t.Fatal(err)
		}
		return h
	}
}

func TestUpgradeValuesAsksBeforeItDeletesWhatTheChartDoesNotRender(t *testing.T) {
	svc, history := installPostRendered(t)
	want := RemovedResource{Kind: "Service", Namespace: testNS, Name: "added"}
	res, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", true)
	if err != nil || len(res.Removes) != 1 || res.Removes[0] != want {
		t.Fatalf("preview: %+v, %v", res, err)
	}
	_, err = svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", false)
	var removals *RemovalsError
	if !errors.As(err, &removals) || !errors.Is(err, ErrRemovesResources) || len(removals.Removes) != 1 || removals.Removes[0] != want {
		t.Fatalf("save: %v", err)
	}
	// an editor without reveal gets the same list
	_, err = svc.UpgradeValuesWithoutReveal(identity("admin"), testNS, testRelease, "v: changed\n", false)
	if removals = nil; !errors.As(err, &removals) || len(removals.Removes) != 1 || removals.Removes[0] != want {
		t.Fatalf("save without reveal: %v", err)
	}
	if len(history()) != 1 {
		t.Fatalf("a refused save wrote a revision: %d", len(history()))
	}
	if _, err := svc.UpgradeValues(ConfirmRemovals(identity("admin"), want), testNS, testRelease, "v: changed\n", false); err != nil {
		t.Fatalf("confirmed save: %v", err)
	}
	if len(history()) != 2 {
		t.Fatal("the confirmed save wrote no revision")
	}
}

// The confirm covers what was shown and nothing else.
func TestUpgradeValuesAsksAgainAboutWhatTheConfirmDidNotName(t *testing.T) {
	svc, history := installPostRendered(t)
	other := RemovedResource{Kind: "Secret", Namespace: testNS, Name: "other"}
	for _, ctx := range []context.Context{ConfirmRemovals(identity("admin")), ConfirmRemovals(identity("admin"), other)} {
		if _, err := svc.UpgradeValues(ctx, testNS, testRelease, "v: changed\n", false); !errors.Is(err, ErrRemovesResources) {
			t.Fatalf("save: %v", err)
		}
	}
	if len(history()) != 1 {
		t.Fatal("a refused save wrote a revision")
	}
}

func TestConfirmedRemovalsTakesNoneFromABoolean(t *testing.T) {
	for in, want := range map[string]int{`{"confirmRemoved":true}`: 0, `{"confirmRemoved":false}`: 0, `{"confirmRemoved":[{"kind":"Service","name":"a"}]}`: 1} {
		var req UpgradeValuesRequest
		if err := json.Unmarshal([]byte(in), &req); err != nil || len(req.ConfirmRemoved) != want {
			t.Errorf("%s: %+v, %v", in, req.ConfirmRemoved, err)
		}
	}
}

// A post-renderer's resource that Helm keeps is not deleted, so it is not asked about.
func TestUpgradeValuesDoesNotAskAboutAKeptResource(t *testing.T) {
	svc, store := installStored(t, testChart("parent", configMap("parent-cm")))
	rel, err := store.Get(testRelease, 1)
	if err != nil {
		t.Fatal(err)
	}
	rel.Manifest += "---\napiVersion: v1\nkind: Service\nmetadata:\n  name: added\n  annotations:\n    helm.sh/resource-policy: keep\n"
	if err := store.Update(rel); err != nil {
		t.Fatal(err)
	}
	res, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", false)
	if err != nil || len(res.Removes) != 0 {
		t.Fatalf("%+v, %v", res, err)
	}
}

// A resource the values turn off is in the diff already and is what was asked for; a render that differs each time
// (random names) renames, which deletes the old one, so it is asked about rather than refused.
func TestUpgradeValuesRemovals(t *testing.T) {
	optional := map[string]string{
		"templates/cm.yaml":    configMap("kept")["templates/cm.yaml"],
		"templates/extra.yaml": "{{ if ne .Values.v \"off\" }}\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: extra\n{{ end }}\n",
		"templates/keep.yaml":  "{{ if ne .Values.v \"off\" }}\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: stays\n  annotations:\n    helm.sh/resource-policy: keep\n{{ end }}\n",
	}
	svc, _ := installStored(t, testChart("parent", optional))
	res, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: \"off\"\n", false)
	if err != nil || len(res.Removes) != 0 {
		t.Fatalf("a resource the values turn off: %+v, %v", res, err)
	}

	random := testChart("parent", map[string]string{"templates/cm.yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: n-{{ randNumeric 12 }}\ndata:\n  v: {{ .Values.v | quote }}\n"})
	svc, _ = installStored(t, random)
	res, err = svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", true)
	if err != nil || len(res.Removes) != 1 {
		t.Fatalf("a random name is told: %+v, %v", res, err)
	}
	stable := testChart("parent", map[string]string{"templates/cm.yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: s\ndata:\n  v: {{ now | unixEpoch | quote }}\n  r: {{ randAlphaNum 8 | quote }}\n"})
	svc, _ = installStored(t, stable)
	res, err = svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", false)
	if err != nil || len(res.Removes) != 0 {
		t.Fatalf("random content under a stable name: %+v, %v", res, err)
	}
}
