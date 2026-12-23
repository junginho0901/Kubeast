package api

import (
	"encoding/json"
	"net/http"
	"os"
	"testing"
)

// The AI builder's prompt names the drawing keys the screens read (ai-service dashboard_builder.DRAW_KEYS). The fixture
// is a document written the way the prompt says, with no model; the check a card waits for (POST /validate) must accept
// it whole, so a key the prompt teaches is never one the schema refuses.
const aiDrawKeysFile = "../../../ai-service/tests/fixtures/dashboard_builder_draw_keys.json"

func TestTheDocumentTheBuilderPromptTeachesPassesTheCheckBeforeACard(t *testing.T) {
	raw, err := os.ReadFile(aiDrawKeysFile)
	if err != nil {
		t.Fatal(err)
	}
	// the chat's cluster is written into a create by ai-service (the prompt tells the model to leave it out); a check
	// asks for one, so the test puts a cluster in as ai-service does
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	doc["metadata"].(map[string]any)["scope"] = map[string]any{"cluster": "*"}
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/validate", doc)
	if rec.Code != http.StatusOK {
		t.Fatalf("validate = %d %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Valid    bool              `json:"valid"`
		Problems []json.RawMessage `json:"problems"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.Valid {
		t.Fatalf("the fixture is refused: %s", rec.Body.String())
	}
}

func TestAScriptAddressInAnyLinkPlaceOfTheDocumentIsRefused(t *testing.T) {
	// the four places a link's address is held (the dashboard's, a panel's fieldDefaults, an override's, a panel's ext)
	raw, err := os.ReadFile(aiDrawKeysFile)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	doc["metadata"].(map[string]any)["scope"] = map[string]any{"cluster": "*"}
	spec := doc["spec"].(map[string]any)
	bad := []any{map[string]any{"title": "x", "url": "javascript:alert(1)"}}
	spec["links"] = bad
	panels := spec["panels"].(map[string]any)
	requests := panels["requests"].(map[string]any)
	requests["fieldDefaults"].(map[string]any)["links"] = bad
	requests["overrides"].([]any)[0].(map[string]any)["set"].(map[string]any)["links"] = bad
	panels["pods"].(map[string]any)["ext"].(map[string]any)["links"] = bad
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/validate", doc)
	var got struct {
		Valid    bool `json:"valid"`
		Problems []struct {
			Path string `json:"path"`
		} `json:"problems"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{
		"spec.links[0].url": false, "spec.panels.requests.fieldDefaults.links[0].url": false,
		"spec.panels.requests.overrides[0].set.links[0].url": false, "spec.panels.pods.ext.links[0].url": false,
	}
	for _, p := range got.Problems {
		if _, ok := want[p.Path]; ok {
			want[p.Path] = true
		}
	}
	if got.Valid {
		t.Fatalf("script addresses were accepted: %s", rec.Body.String())
	}
	for path, found := range want {
		if !found {
			t.Errorf("no problem for %s: %s", path, rec.Body.String())
		}
	}
}

func TestAnUnknownTopLevelKeyOfThePanelIsStillRefused(t *testing.T) {
	// the prompt puts every drawing key in options, ext, overrides or fieldDefaults; a key beside them is a mistake the check names
	hs := newHarness(t)
	doc := `{"apiVersion":"kubeast.io/dashboards/v1alpha1","kind":"Dashboard","metadata":{"name":"x","title":"x","scope":{"cluster":"*"}},"spec":{"time":{"from":"now-6h","to":"now"},"panels":{"a":{"kind":"timeseries","title":"a","custom":{"lineWidth":2}}},"layout":{"items":[{"panel":"a","x":0,"y":0,"w":24,"h":8}]}}}`
	rec := hs.do(writer, http.MethodPost, "/validate", json.RawMessage(doc))
	var got struct {
		Valid bool `json:"valid"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Valid {
		t.Fatalf("a panel with a top-level custom key was accepted: %s", rec.Body.String())
	}
}
