package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A short query path is a GET as it was; a long one of /api/v1/query or query_range is the same parameters as a POST form.
func TestPromRequestShapeSendsLongQueriesAsAForm(t *testing.T) {
	short := "/api/v1/query?query=up&time=1"
	if m, p, f := promRequestShape(short); m != http.MethodGet || p != short || f != "" {
		t.Fatalf("%s %s %s", m, p, f)
	}
	long := "/api/v1/query?query=" + strings.Repeat("a", promPostAbove) + "&time=1"
	if m, p, f := promRequestShape(long); m != http.MethodPost || p != "/api/v1/query" || f != long[len("/api/v1/query?"):] {
		t.Fatalf("%s %s", m, p)
	}
	other := "/api/v1/labels?x=" + strings.Repeat("a", promPostAbove)
	if m, _, _ := promRequestShape(other); m != http.MethodGet {
		t.Fatalf("%s", m)
	}
}

func TestPromExternalSendsALongQueryAsAPostForm(t *testing.T) {
	var got struct {
		method, ctype, query, rawQuery string
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		got.method, got.ctype, got.query, got.rawQuery = r.Method, r.Header.Get("Content-Type"), r.PostForm.Get("query"), r.URL.RawQuery
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	e := &promExternal{baseURL: srv.URL}
	long := strings.Repeat("a", promPostAbove)
	resp, err := e.send(context.Background(), "/api/v1/query?query="+long+"&time=1")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if got.method != http.MethodPost || got.ctype != "application/x-www-form-urlencoded" || got.query != long || got.rawQuery != "" {
		t.Fatalf("%+v", got)
	}
	resp, err = e.send(context.Background(), "/api/v1/query?query=up&time=1")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if got.method != http.MethodGet || got.rawQuery != "query=up&time=1" {
		t.Fatalf("%+v", got)
	}
}
