package k8s_test

import (
	"flag"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

var updatePodGolden = flag.Bool("update-pod-golden", false, "rewrite testdata/pods_passive_golden from the answers now")

// GET /api/v1/pods/page without passive answers these bytes: status, the headers it sets and the body, written by the
// code from before passive=1 was added.
func TestPodPageAnswersWithoutPassiveAreTheRecordedBytes(t *testing.T) {
	for _, c := range []struct{ name, kind, query string }{
		{"index", "index", "limit=50"},
		{"index-403", "index-403", "limit=50"},
		{"list", "list", "limit=50&sort=name"},
		{"list-403", "list-403", "limit=50"},
		{"list-503", "list-503", "limit=50"},
	} {
		t.Run(c.name, func(t *testing.T) {
			svc, ctx := k8s.GoldenPods(t, c.kind)
			h := handler.New(svc, config.Config{}, nil)
			rec := httptest.NewRecorder()
			h.GetPodPage(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/pods/page?"+c.query, nil))
			got := fmt.Sprintf("%d\nContent-Type: %s\nRetry-After: %s\n\n%s", rec.Code, rec.Header().Get("Content-Type"), rec.Header().Get("Retry-After"), rec.Body.String())
			path := filepath.Join("testdata", "pods_passive_golden", c.name+".txt")
			if *updatePodGolden {
				if err := os.WriteFile(path, []byte(got), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			want, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if got != string(want) {
				t.Errorf("answer changed\n got: %q\nwant: %q", got, want)
			}
		})
	}
}
