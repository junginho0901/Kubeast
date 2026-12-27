package helm

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/storage/driver"
	"k8s.io/cli-runtime/pkg/genericclioptions"
	"k8s.io/client-go/rest"
)

type onlyREST struct {
	genericclioptions.RESTClientGetter
	host string
}

func (o onlyREST) ToRESTConfig() (*rest.Config, error) { return &rest.Config{Host: o.host}, nil }

// so that fetchRelease reads through the storage, not through the REST config
type otherName struct{ driver.Driver }

func (otherName) Name() string { return "other" }

const genSecret = "{{ if not (lookup \"v1\" \"Secret\" .Release.Namespace \"gen\") }}\napiVersion: v1\nkind: Secret\nmetadata:\n  name: gen\nstringData:\n  p: x\n{{ end }}\n"

// a cluster that has the Secret `gen`
func withLiveSecret(t *testing.T, svc *Service) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api/v1":
			_, _ = w.Write([]byte(`{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"secrets","singularName":"","namespaced":true,"kind":"Secret","verbs":["get","list"]}]}`))
		case strings.HasSuffix(r.URL.Path, "/secrets/gen"):
			_, _ = w.Write([]byte(`{"kind":"Secret","apiVersion":"v1","metadata":{"name":"gen","namespace":"` + testNS + `"}}`))
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(srv.Close)
	old := svc.configOverride
	svc.configOverride = func(ctx context.Context, ns string) (*action.Configuration, error) {
		cfg, err := old(ctx, ns)
		if err != nil {
			return nil, err
		}
		c := *cfg
		c.RESTClientGetter = onlyREST{host: srv.URL}
		st := *c.Releases
		st.Driver = otherName{c.Releases.Driver}
		c.Releases = &st
		return &c, nil
	}
}

func lookupChart() *chart.Chart {
	files := configMap("parent-cm")
	files["templates/gen.yaml"] = genSecret
	return testChart("parent", files)
}

// A Secret made only while a lookup does not find it (the documented case). The save deletes it.
func TestUpgradeValuesAsksAboutWhatALookupNowLeavesOut(t *testing.T) {
	svc, store := installStored(t, lookupChart())
	withLiveSecret(t, svc)
	if _, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", true); err != nil {
		t.Fatal(err)
	}
	_, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", false)
	if !errors.Is(err, ErrRemovesResources) {
		rel, _ := store.Get(testRelease, 2)
		t.Fatalf("save: err=%v; revision 2 still holds the Secret: %v", err, rel != nil && strings.Contains(rel.Manifest, "kind: Secret"))
	}
}

// The confirm covers more than the preview showed.
func TestUpgradeValuesConfirmCoversOnlyWhatThePreviewShowed(t *testing.T) {
	svc, store := installStored(t, lookupChart())
	rel, err := store.Get(testRelease, 1)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := addsSidecar{}.Run(bytes.NewBufferString(rel.Manifest))
	rel.Manifest = b.String()
	if err := store.Update(rel); err != nil {
		t.Fatal(err)
	}
	withLiveSecret(t, svc)
	res, err := svc.UpgradeValues(identity("admin"), testNS, testRelease, "v: changed\n", true)
	if err != nil {
		t.Fatal(err)
	}
	_, err = svc.UpgradeValues(ConfirmRemovals(identity("admin"), res.Removes...), testNS, testRelease, "v: changed\n", false)
	if !errors.Is(err, ErrRemovesResources) || !strings.Contains(err.Error(), "Secret/gen") {
		t.Fatalf("not asked: %v", err)
	}
	var rm *RemovalsError
	errors.As(err, &rm)
	if _, err := svc.UpgradeValues(ConfirmRemovals(identity("admin"), rm.Removes...), testNS, testRelease, "v: changed\n", false); err != nil {
		t.Fatalf("confirmed as told: %v", err)
	}
}
