package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// A value PostgreSQL's text cannot hold is refused before a query reads it.
func TestAQueryValueOrAClusterWithNulIsRefused(t *testing.T) {
	hs := newHarness(t)
	for _, path := range []string{"/?q=a%00", "/?folder=%00", "/?tag=%ff", "/?author=a%00b", "/library-panels?q=%00", "/playlists?q=%00"} {
		if rec := hs.do(writer, http.MethodGet, path, nil); rec.Code != http.StatusBadRequest {
			t.Errorf("GET %s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
	for path, body := range map[string]map[string]any{
		"/library-panels": {"name": "n", "cluster": "c\x001", "visibility": "shared", "panel": libPanel("up")},
		"/playlists":      {"name": "n", "cluster": "c\x001", "dashboards": []string{}},
	} {
		if rec := hs.do(admin, http.MethodPost, path, body); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), model.NulMessage[len("must "):]) {
			t.Errorf("POST %s = %d %s", path, rec.Code, rec.Body.String())
		}
	}
}
