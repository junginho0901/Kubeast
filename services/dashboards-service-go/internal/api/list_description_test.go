package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// A list row carries the start of the dashboard's description (one line for a dashboard list panel), cut to
// SummaryDescriptionMax characters on a character boundary, and still never its panels, queries or source; who may list
// a dashboard is unchanged.
func TestTheListRowCarriesTheStartOfTheDescriptionAndNothingMore(t *testing.T) {
	hs := newHarness(t)
	long := doc("long")
	long.Metadata.Description = strings.Repeat("é", store.SummaryDescriptionMax+50)
	hs.create(writer, long, "shared")
	short := doc("short")
	short.Metadata.Description = "Traffic overview"
	hs.create(writer, short, "shared")
	hidden := doc("hidden")
	hidden.Metadata.Description = "private words"
	hs.create(otherWriter, hidden, "private")

	rec := hs.do(reader, http.MethodGet, "/", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list = %d %s", rec.Code, rec.Body.String())
	}
	var list struct {
		Items []summary `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, it := range list.Items {
		got[it.Name] = it.Description
	}
	if n := utf8.RuneCountInString(got["long"]); n != store.SummaryDescriptionMax || !utf8.ValidString(got["long"]) {
		t.Fatalf("a long description is %d characters, valid=%v", n, utf8.ValidString(got["long"]))
	}
	if got["short"] != "Traffic overview" {
		t.Fatalf("a short description = %q", got["short"])
	}
	if _, listed := got["hidden"]; listed || strings.Contains(rec.Body.String(), "private words") {
		t.Fatalf("a private dashboard of another person is in the list: %s", rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "secret_metric_in_a_query_total") {
		t.Fatalf("a list row holds a query: %s", rec.Body.String())
	}
}
