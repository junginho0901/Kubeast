package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/anomaly"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// While the cluster's settings or its stores cannot be read, a named store is not said to be unregistered.
func TestANamedStoreIsNotCalledMissingWhileTheStoresCannotBeRead(t *testing.T) {
	always := func(context.Context, string) bool { return true }
	for name, set := range map[string]func(*traces.Store, *logsearch.Searcher){
		"settings": func(ts *traces.Store, ls *logsearch.Searcher) {
			ts.NamesUnreadable, ls.NamesUnreadable = always, always
		},
		"stores": func(ts *traces.Store, ls *logsearch.Searcher) { ts.StoresUnlisted, ls.StoresUnlisted = always, always },
	} {
		tf, ts := ownStoreFixture(t, func(http.ResponseWriter, *http.Request) {})
		ts.OwnStores = func(context.Context, string) []traces.NamedPlace { return nil }
		lf := newLogSearchFixture(t, lokiAnswers())
		lf.h.logSearch.OwnStores = func(context.Context, string) []logsearch.NamedStore { return nil }
		set(ts, lf.h.logSearch)

		r := logSearchRequestAs(traceTarget("/api/v1/traces/search", `{}`), "self", "", podReader)
		w := tf.serve(tf.h.TraceSearchAll, r.WithContext(traces.WithSource(r.Context(), "main")))
		if d := detailOf(t, w); w.Code != http.StatusServiceUnavailable || strings.Contains(d, "not registered") || w.Header().Get("Retry-After") == "" || len(tf.requests) != 0 {
			t.Errorf("%s traces: %d %q retry %q", name, w.Code, d, w.Header().Get("Retry-After"))
		}
		r = logSearchRequestAs("/api/v1/namespaces/apps/logsearch/labels", "self", "apps", podReader)
		w = lf.serve(lf.h.LogLabelsNamespace, r.WithContext(logsearch.WithSource(r.Context(), "main")))
		if w.Code != http.StatusServiceUnavailable || strings.Contains(w.Body.String(), "not registered") || w.Header().Get("Retry-After") == "" || len(lf.queries) != 0 {
			t.Errorf("%s logs: %d %s", name, w.Code, w.Body)
		}
	}
}

// The log and trace checks of an investigation say a named store is missing, as the reads do.
func TestTheChecksSayANamedStoreTheClusterDoesNotHave(t *testing.T) {
	tf, ts := ownStoreFixture(t, func(http.ResponseWriter, *http.Request) {})
	ts.OwnStores = func(context.Context, string) []traces.NamedPlace { return nil }
	lf := newLogSearchFixture(t, lokiAnswers())
	lf.h.logSearch.OwnStores = func(context.Context, string) []logsearch.NamedStore { return nil }
	r := logSearchRequestAs("/api/v1/namespaces/shop/anomalies", "self", "shop", podReader)
	r = r.WithContext(traces.WithSource(logsearch.WithSource(r.Context(), "gone"), "gone"))
	none := func() string { return "" }
	if why := tf.h.traceChecksRefusal(r, "shop", anomaly.Window{}, none); !strings.Contains(why, `trace store "gone" is not registered`) {
		t.Errorf("traces: %q", why)
	}
	if why := lf.h.logChecksRefusal(r, nil, "shop", anomaly.Window{}, none); !strings.Contains(why, `log store "gone" is not registered`) {
		t.Errorf("logs: %q", why)
	}
}

// The connection check says a named store is missing, and an answer kept for another source is not given for it.
func TestTheConnectionCheckSaysANamedStoreTheClusterDoesNotHave(t *testing.T) {
	h := namesCheck(t, &namesLoki{}, &namesTempo{})
	h.logSearch.OwnStores = func(context.Context, string) []logsearch.NamedStore { return nil }
	h.traceStore.OwnStores = func(context.Context, string) []traces.NamedPlace { return nil }
	pressCheck(t, h) // kept: the answer with no source
	resp := pressCheckFrom(t, h, "gone")
	for _, id := range []string{"log_store", "trace_store"} {
		if row := checkRow(resp, id); !strings.Contains(row.Detail, `"gone" is not registered`) {
			t.Errorf("%s: %+v", id, row)
		}
	}
}

func pressCheckFrom(t *testing.T, h *Handler, source string) connectioncheck.Response {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/connection-check?source="+source, nil)
	p := auth.TokenPayload{UserID: "u1", Email: "admin@example.com", Perms: auth.PermissionMatrix{"*": {auth.PermClustersUpdate}}}
	ctx := cluster.WithID(auth.WithPayload(req.Context(), p), "c")
	ctx = traces.WithSource(logsearch.WithSource(ctx, source), source)
	rec := httptest.NewRecorder()
	h.ConnectionCheck(rec, req.WithContext(ctx))
	return decodeCheck(t, rec)
}
