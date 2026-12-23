package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// withNote is d with a text panel whose options nest levels deep inside the options' own object.
func withNote(d model.Dashboard, levels int) model.Dashboard {
	opts := strings.Repeat(`{"a":`, levels-1) + `{}` + strings.Repeat(`}`, levels-1)
	d.Spec.Panels["note"] = model.Panel{Kind: "text", Options: json.RawMessage(opts)}
	d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: "note", X: 0, Y: 8, W: 12, H: 3})
	return d
}

// A create whose document nests JSON past model.MaxJSONDepth is a 400 naming the document; at the cap it is stored.
func TestADocumentNestedPastTheDepthCapIsRefused(t *testing.T) {
	hs := newHarness(t)
	// the fixture holds levels deeper than the options' own place (a query under a panel), so the options grow until
	// the document is the wanted depth
	depthOf := func(levels int) int {
		b, err := json.Marshal(withNote(doc("probe"), levels))
		if err != nil {
			t.Fatal(err)
		}
		return model.JSONDepth(b)
	}
	levels := 1
	for depthOf(levels) < model.MaxJSONDepth && levels <= model.MaxJSONDepth {
		levels++
	}
	if depthOf(levels) != model.MaxJSONDepth || depthOf(levels+1) != model.MaxJSONDepth+1 {
		t.Fatalf("options of %d levels make the document %d deep, one more %d", levels, depthOf(levels), depthOf(levels+1))
	}
	atCap := withNote(doc("at-cap"), levels)
	hs.create(writer, atCap, "shared")

	past := withNote(doc("past"), levels+1)
	rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": past})
	if got := problemPaths(t, rec.Body.Bytes()); rec.Code != http.StatusBadRequest || len(got) != 1 || got[0] != "document" {
		t.Fatalf("create past the depth cap = %d %.300s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), model.DepthMessage) {
		t.Fatalf("the answer does not say the cap: %.300s", rec.Body.String())
	}
}
