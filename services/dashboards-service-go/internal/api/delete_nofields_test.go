package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// A delete reads no body: one naming a field is a 400 naming it and the dashboard stays; an empty body and {} delete.
func TestADeleteWithABodyNamingAFieldIsRefused(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("gone"), "private").Dashboard.Metadata.ID
	rec := hs.do(writer, http.MethodDelete, "/"+id, `{"force":true}`)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `unknown field \"force\"`) {
		t.Fatalf("delete with a field = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodGet, "/"+id, nil); rec.Code != http.StatusOK {
		t.Fatalf("the dashboard after the refused delete = %d", rec.Code)
	}
	for _, body := range []any{nil, `{}`} {
		hs := newHarness(t)
		id := hs.create(writer, doc("gone"), "private").Dashboard.Metadata.ID
		if rec := hs.do(writer, http.MethodDelete, "/"+id, body); rec.Code != http.StatusNoContent {
			t.Fatalf("delete with body %v = %d %s", body, rec.Code, rec.Body.String())
		}
	}
}

// A body that is broken or past the body cap is no empty body: the delete is refused (400, or 413 past the cap), the
// dashboard stays and the failure leaves its row.
func TestADeleteWithABrokenOrTooLargeBodyIsRefused(t *testing.T) {
	for _, c := range []struct {
		name, body string
		status     int
	}{
		{"a value with nothing after the colon", `{"force":}`, http.StatusBadRequest},
		{"an object left open", `{"force":true`, http.StatusBadRequest},
		{"a word that is no JSON", `{"force":tru}`, http.StatusBadRequest},
		{"a body past 1 MiB", "{}" + strings.Repeat(" ", limits.DefaultMaxBody+16), http.StatusRequestEntityTooLarge},
	} {
		hs := newHarness(t)
		id := hs.create(writer, doc("stays"), "private").Dashboard.Metadata.ID
		req := httptest.NewRequest(http.MethodDelete, "/"+id, strings.NewReader(c.body))
		req = req.WithContext(context.WithValue(req.Context(), auth.TokenPayloadContextKey(), writer))
		rec := httptest.NewRecorder()
		limits.MaxBody(limits.DefaultMaxBody)(hs.h).ServeHTTP(rec, req)
		if rec.Code != c.status {
			t.Errorf("%s: delete = %d %.200s, want %d", c.name, rec.Code, rec.Body.String(), c.status)
		}
		if rec := hs.do(writer, http.MethodGet, "/"+id, nil); rec.Code != http.StatusOK {
			t.Errorf("%s: the dashboard after the refused delete = %d", c.name, rec.Code)
		}
		got := hs.rows.take()
		if len(got) != 1 || got[0].Action != ActionDelete || got[0].Result != audit.ResultFailure {
			t.Errorf("%s: rows = %+v, want one failed delete row", c.name, got)
		}
	}
}
