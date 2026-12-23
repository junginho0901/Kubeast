package model

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// The stored size is the document's JSON without its id and version, a character the encoder would escape for HTML
// counted once.
func TestStoredSizeIsTheJSONOfAVersion(t *testing.T) {
	d := Dashboard{APIVersion: APIVersion, Kind: Kind, Metadata: Metadata{ID: "00000000-0000-4000-8000-000000000001", Name: "web",
		Title: "Web", Version: 7, Scope: Scope{Cluster: "c1"}}}
	plain := d
	plain.Metadata.ID, plain.Metadata.Version = "", 0
	b, err := json.Marshal(plain)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := StoredSize(&d); err != nil || got != len(b) {
		t.Fatalf("StoredSize = %d, %v; want %d", got, err, len(b))
	}
	if d.Metadata.ID == "" || d.Metadata.Version != 7 {
		t.Fatal("StoredSize changed the document")
	}
	d.Metadata.Title = "<&>"
	if got, _ := StoredSize(&d); got != len(b) {
		t.Fatalf("a title of three characters the encoder escapes for HTML: %d, want %d", got, len(b))
	}
}

// The two caps measure a document one way: a save's size is the stored size with the id and the version a save sends,
// each character an HTML-escaping encoder would write as six counted once. What a save may send is below what a stored
// dashboard may hold, and leaves a save's body room for its visibility and a message of 255 characters.
func TestBothCapsMeasureTheDocumentOneWay(t *testing.T) {
	d := Dashboard{APIVersion: APIVersion, Kind: Kind, Metadata: Metadata{ID: "00000000-0000-4000-8000-000000000001", Name: "web",
		Title: "<&>", Version: 7, Scope: Scope{Cluster: "c1"}}}
	b, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	escaped, err := json.Marshal("<")
	if err != nil {
		t.Fatal(err)
	}
	escapes := 3 * (len(escaped) - len(`"<"`))
	spec, err := SpecSize(&d)
	if err != nil || spec != len(b)-escapes {
		t.Fatalf("SpecSize = %d, %v; want %d", spec, err, len(b)-escapes)
	}
	stored, _ := StoredSize(&d)
	if idAndVersion := len(`"id":"00000000-0000-4000-8000-000000000001",`) + len(`,"version":7`); spec-stored != idAndVersion {
		t.Fatalf("SpecSize %d − StoredSize %d = %d, want the id and the version, %d", spec, stored, spec-stored, idAndVersion)
	}
	// a message's heaviest characters are the control ones a browser writes as six bytes
	body, err := json.Marshal(map[string]any{"visibility": "private", "message": strings.Repeat(string(rune(1)), 255)})
	if err != nil {
		t.Fatal(err)
	}
	if MaxSpecBytes != limits.DefaultMaxBody-2<<10 || MaxSpecBytes >= MaxStoredBytes || MaxSpecBytes+len(body)+len(`{"dashboard":}`) > limits.DefaultMaxBody {
		t.Fatalf("MaxSpecBytes %d, MaxStoredBytes %d, a save's body %d with %d bytes of other members", MaxSpecBytes, MaxStoredBytes, limits.DefaultMaxBody, len(body))
	}
}
