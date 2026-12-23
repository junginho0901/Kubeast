package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// A cluster with two profile stores: every read goes to the store ?source= names, and to the default without it. The
// audit row's source is the store that was read.
func TestEveryProfileReadGoesToTheStoreTheRequestNames(t *testing.T) {
	t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1") // a registered URL is read under storeurl's address rule
	f := newProfileFixture(t, 100)
	asked := map[string]int{}
	place := func(name string) profiles.Place {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			asked[name]++
			_, _ = w.Write([]byte(profileFlame))
		}))
		t.Cleanup(srv.Close)
		return profiles.Place{Kind: profiles.KindPyroscope, URL: srv.URL, ClusterValue: "kubeast"}
	}
	stores := []profiles.NamedPlace{{Name: "main", Default: true, Place: place("main")}, {Name: "second", Place: place("second")}}
	f.h.profileStore.OwnStores = func(context.Context, string) []profiles.NamedPlace { return stores }

	reads := map[string]struct {
		h   http.HandlerFunc
		url string
	}{
		"render":      {f.h.ProfileRender, "/api/v1/profiles/render?type=" + profileType},
		"top":         {f.h.ProfileTop, "/api/v1/profiles/top?type=" + profileType},
		"top compare": {f.h.ProfileTop, "/api/v1/profiles/top?compare_before=1h&type=" + profileType},
		"series":      {f.h.ProfileSeries, "/api/v1/profiles/series?by=pod&type=" + profileType},
		"types":       {f.h.ProfileTypes, "/api/v1/profiles/types?since=1h"},
		"labels":      {f.h.ProfileLabels, "/api/v1/profiles/labels?since=1h"},
	}
	for name, read := range reads {
		for source, want := range map[string]string{"": "main", "main": "main", "second": "second"} {
			clear(asked)
			f.audit.rows = nil
			target := read.url
			if source != "" {
				target += "&source=" + source
			}
			w := f.top(read.h, target, podReader)
			if asked[want] == 0 || len(asked) != 1 {
				t.Errorf("%s with source %q asked %v, want only %s (%d %s)", name, source, asked, want, w.Code, w.Body)
			}
			for _, row := range f.audit.rows {
				var after map[string]interface{}
				_ = json.Unmarshal(row.After, &after)
				if got, _ := after["source"].(string); got != source {
					t.Errorf("%s with source %q: the row says %q", name, source, got)
				}
			}
		}
	}
	if len(f.queries) != 0 {
		t.Errorf("the install's own store was asked %v", f.queries)
	}
}
