package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
)

// three namespaces, each with a label, a metadata name and a parsed name of its own
var sourcesNamespaces = []string{"apps", "web", "billing"}

// namespaceSelected says whether every matcher of the namespace label name in query lets ns through.
func namespaceSelected(query, name, ns string) bool {
	for _, m := range regexp.MustCompile(regexp.QuoteMeta(name)+`"?(=~|!=|=)"([^"]*)"`).FindAllStringSubmatch(query, -1) {
		switch m[1] {
		case "=":
			if ns != m[2] {
				return false
			}
		case "!=":
			if ns == m[2] {
				return false
			}
		default:
			if !regexp.MustCompile("^(?:" + m[2] + ")$").MatchString(ns) {
				return false
			}
		}
	}
	return true
}

// sourcesStore answers each backend with the lines of the namespaces the request selects, as the store would.
func sourcesStore(backend string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var result []map[string]any
		var lines strings.Builder
		for i, ns := range sourcesNamespaces {
			ts := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC).Add(time.Duration(i) * time.Second)
			if backend == "victorialogs" {
				if !namespaceSelected(r.URL.Query().Get("extra_stream_filters"), "k8s.namespace.name", ns) {
					continue
				}
				b, _ := json.Marshal(map[string]string{"_time": ts.Format(time.RFC3339Nano), "_msg": "x", "level": "warn",
					"_stream":            fmt.Sprintf(`{k8s.namespace.name="%s",only_%s="val-%s"}`, ns, ns, ns),
					"k8s.namespace.name": ns, "only_" + ns: "val-" + ns, "meta_" + ns: "val-" + ns})
				lines.Write(b)
				lines.WriteByte('\n')
				continue
			}
			if !namespaceSelected(r.URL.Query().Get("query"), "k8s_namespace_name", ns) {
				continue
			}
			result = append(result, map[string]any{
				"stream": map[string]string{"k8s_namespace_name": ns, "only_" + ns: "val-" + ns},
				"values": [][]any{{fmt.Sprint(ts.UnixNano()), "x", map[string]any{
					"structuredMetadata": map[string]string{"meta_" + ns: "val-" + ns, "detected_level": "warn"},
					"parsed":             map[string]string{"parsed_" + ns: "val-" + ns}}}},
			})
		}
		if backend == "victorialogs" {
			_, _ = w.Write([]byte(lines.String()))
			return
		}
		data := map[string]any{"resultType": "streams", "result": result}
		if r.Header.Get("X-Loki-Response-Encoding-Flags") != "" {
			data["encodingFlags"] = []string{"categorize-labels"}
		} else {
			for _, s := range result {
				for _, v := range s["values"].([][]any) {
					s["values"] = [][]any{v[:2]}
				}
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "success", "data": data})
	}
}

func newSourcesPool(t *testing.T, backend string) (*logSearchFixture, *QueryPool) {
	t.Helper()
	srv := httptest.NewServer(sourcesStore(backend))
	t.Cleanup(srv.Close)
	labels := logsearch.Labels{Cluster: "k8s_cluster_name", Namespace: "k8s_namespace_name", Pod: "k8s_pod_name", Container: "k8s_container_name"}
	if backend == "victorialogs" {
		labels = logsearch.Labels{Cluster: "k8s.cluster.name", Namespace: "k8s.namespace.name", Pod: "k8s.pod.name", Container: "k8s.container.name"}
	}
	s, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: backend, URL: srv.URL, LogQLEnabled: true, Labels: labels, Clusters: map[string]string{"self": "kubeast"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 100, Timeout: 2 * time.Second, PerUserPerMinute: 100,
	})
	if err != nil {
		t.Fatal(err)
	}
	f := &logSearchFixture{store: &memAudit{}}
	f.h = &Handler{auditStore: f.store}
	f.h.SetLogSearch(s)
	f.h.logSearchCanI = func(context.Context, string) (bool, error) { return true, nil }
	return f, NewQueryPool(f.h, QueryPoolOptions{NamespaceScope: true})
}

// A grant held to namespaces gets no label name or value of another namespace with sources=true.
func TestSourcesOfAGrantHeldToNamespacesAreOfItsNamespaces(t *testing.T) {
	target := logqlTarget("/api/v1/logsearch/query", `{k8s_namespace_name=~".+"}`, "&since=30m&sources=true")
	for _, backend := range []string{"loki", "victorialogs"} {
		_, pool := newSourcesPool(t, backend)
		q := target
		if backend == "victorialogs" {
			q = logqlTarget("/api/v1/logsearch/query", "x", "&since=30m&sources=true")
		}
		held := poolLog(pool.LogQL, q, logsHeldToAppsWeb)
		var res logsearch.Result
		if err := json.Unmarshal(held.Body.Bytes(), &res); err != nil || held.Code != http.StatusOK || len(res.Lines) != 2 || len(res.Streams) != 2 || res.Lines[0].Fields == nil {
			t.Fatalf("%s: %d %s (%v)", backend, held.Code, held.Body, err)
		}
		if body := held.Body.String(); !strings.Contains(body, "only_apps") || !strings.Contains(body, "meta_web") || strings.Contains(body, "billing") {
			t.Errorf("%s: %s", backend, body)
		}
		// the store holds it: a grant of the whole cluster reads it
		if body := poolLog(pool.LogQL, q, otherLogReader).Body.String(); !strings.Contains(body, "only_billing") || !strings.Contains(body, "meta_billing") {
			t.Errorf("%s, whole grant: %s", backend, body)
		}
	}
}

// The AI's two reads (/logsearch/logql, and /logsearch/query without sources) and the structured search have none of the
// members sources adds, whatever they are asked.
func TestOnlyTheQueryRouteWithSourcesAddsLevelsAndLabels(t *testing.T) {
	added := regexp.MustCompile(`"(level|stream|fields|streams|labelsCut)":`)
	for _, backend := range []string{"loki", "victorialogs"} {
		f, pool := newSourcesPool(t, backend)
		q := `{k8s_namespace_name="apps"}`
		if backend == "victorialogs" {
			q = "x"
		}
		console := func(serve http.HandlerFunc, path, q, rest string) *httptest.ResponseRecorder {
			return poolLog(serve, logqlTarget(path, q, "&since=30m"+rest), otherLogReader)
		}
		for name, w := range map[string]*httptest.ResponseRecorder{
			"logql":           console(f.h.LogQLSearchAll, "/api/v1/logsearch/logql", q, "&sources=true"),
			"pool logql":      console(pool.LogQLSearch, "/api/v1/logsearch/logql", q, "&sources=true"),
			"pool query":      console(pool.LogQL, "/api/v1/logsearch/query", q, ""),
			"search":          console(f.h.LogSearchAll, "/api/v1/logsearch", "x", "&sources=true"),
			"query, no asked": console(f.h.LogQLAll, "/api/v1/logsearch/query", q, "&sources=false"),
		} {
			if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"line":"x"`) || added.MatchString(w.Body.String()) {
				t.Errorf("%s %s: %d %s", backend, name, w.Code, w.Body)
			}
		}
		if w := console(f.h.LogQLAll, "/api/v1/logsearch/query", q, "&sources=true"); !added.MatchString(w.Body.String()) {
			t.Errorf("%s with sources: %d %s", backend, w.Code, w.Body)
		}
	}
}
