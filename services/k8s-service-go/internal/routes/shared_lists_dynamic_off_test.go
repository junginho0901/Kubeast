package routes

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"sort"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
)

// dynamicListRoutes are the list routes of the kinds read through the dynamic client: the kinds of the Gateway API,
// of DRA and the VPA.
var dynamicListRoutes = []string{
	"/api/v1/namespaces/{namespace}/vpas", "/api/v1/vpas/all",
	"/api/v1/namespaces/{namespace}/gateways", "/api/v1/gateways/all",
	"/api/v1/gatewayclasses",
	"/api/v1/namespaces/{namespace}/httproutes", "/api/v1/httproutes/all",
	"/api/v1/namespaces/{namespace}/grpcroutes", "/api/v1/grpcroutes/all",
	"/api/v1/namespaces/{namespace}/referencegrants", "/api/v1/referencegrants/all",
	"/api/v1/namespaces/{namespace}/backendtlspolicies", "/api/v1/backendtlspolicies/all",
	"/api/v1/deviceclasses",
	"/api/v1/namespaces/{namespace}/resourceclaims", "/api/v1/resourceclaims/all",
	"/api/v1/namespaces/{namespace}/resourceclaimtemplates", "/api/v1/resourceclaimtemplates/all",
	"/api/v1/resourceslices",
}

const dynamicOffGolden = "testdata/shared_lists_dynamic_off.json"

// dynamicOffRecord is what a person got of a list route and what it took of the API server.
type dynamicOffRecord struct {
	Status       int      `json:"status"`
	ContentType  string   `json:"contentType"`
	NotInstalled string   `json:"notInstalled"`
	Body         string   `json:"body"`
	Requests     []string `json:"requests"`
}

// dynamicOffRecords reads every dynamic list route as alice (the whole cluster) and as dan (limited to shop), plain and
// with a label selector, one request at a time, and keys what each gave by route, person and query.
func dynamicOffRecords(t *testing.T, sw handler.SharedListSwitch) map[string]dynamicOffRecord {
	t.Helper()
	api := newListAPI()
	srv := listRouter(t, api, sw)
	out := map[string]dynamicOffRecord{}
	for _, route := range dynamicListRoutes {
		for _, who := range []struct{ user, scope string }{{"alice@example.com", ""}, {"dan@example.com", "shop"}} {
			for _, query := range []string{"force_refresh=false", "labelSelector=app%3Dweb"} {
				api.forget()
				req, err := http.NewRequest(http.MethodGet, srv.URL+strings.Replace(route, "{namespace}", "shop", 1)+"?"+query, nil)
				if err != nil {
					t.Fatal(err)
				}
				req.Header.Set("X-Test-User", who.user)
				if who.scope != "" {
					req.Header.Set("X-Test-Scope", who.scope)
				}
				res, err := srv.Client().Do(req)
				if err != nil {
					t.Fatalf("%s: %v", route, err)
				}
				b, _ := io.ReadAll(res.Body)
				res.Body.Close()
				out[route+" "+who.user+" "+query] = dynamicOffRecord{
					Status:       res.StatusCode,
					ContentType:  res.Header.Get("Content-Type"),
					NotInstalled: res.Header.Get("X-Kubeast-Not-Installed"),
					Body:         string(b),
					Requests:     api.requestsSent(),
				}
			}
		}
	}
	for _, who := range api.discoveryUsers() {
		if who != "" {
			t.Errorf("a discovery request went as %q, want Kubeast's own (no user)", who)
		}
	}
	return out
}

// With the list reads off, or on and turned off for the list reads alone, the dynamic list routes answer the bytes they
// answered before they were shared, and ask the API server what they asked: testdata/shared_lists_dynamic_off.json was
// written by the code before they were (UPDATE_SHARED_LISTS_DYNAMIC_OFF=1).
func TestDynamicListRoutesOffAreTheBytesTheyWere(t *testing.T) {
	if os.Getenv("UPDATE_SHARED_LISTS_DYNAMIC_OFF") != "" {
		b, err := json.MarshalIndent(dynamicOffRecords(t, nil), "", " ")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dynamicOffGolden, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	raw, err := os.ReadFile(dynamicOffGolden)
	if err != nil {
		t.Fatal(err)
	}
	var want map[string]dynamicOffRecord
	if err := json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}
	if len(want) != len(dynamicListRoutes)*4 {
		t.Fatalf("the golden file has %d cases, want %d", len(want), len(dynamicListRoutes)*4)
	}
	for name, got := range map[string]map[string]dynamicOffRecord{
		"switch off":            dynamicOffRecords(t, nil),
		"list reads turned off": dynamicOffRecords(t, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{ListReads: true}, 1)}),
	} {
		keys := make([]string, 0, len(want))
		for k := range want {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			w, g := want[k], got[k]
			if w.Status != g.Status || w.ContentType != g.ContentType || w.NotInstalled != g.NotInstalled || w.Body != g.Body || strings.Join(w.Requests, "\n") != strings.Join(g.Requests, "\n") {
				t.Errorf("%s: %s: got %d %q %q %.200s %v, want %d %q %q %.200s %v", name, k, g.Status, g.ContentType, g.NotInstalled, g.Body, g.Requests, w.Status, w.ContentType, w.NotInstalled, w.Body, w.Requests)
			}
		}
	}
}
