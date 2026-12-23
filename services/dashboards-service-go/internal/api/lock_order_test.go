package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// writeJSONB writes v as jsonb gives it back: an object's keys by length, then by bytes; numbers as they were read.
func writeJSONB(buf *bytes.Buffer, v any) {
	switch x := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			if len(keys[i]) != len(keys[j]) {
				return len(keys[i]) < len(keys[j])
			}
			return keys[i] < keys[j]
		})
		buf.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				buf.WriteByte(',')
			}
			kb, _ := json.Marshal(k)
			buf.Write(kb)
			buf.WriteByte(':')
			writeJSONB(buf, x[k])
		}
		buf.WriteByte('}')
	case []any:
		buf.WriteByte('[')
		for i, e := range x {
			if i > 0 {
				buf.WriteByte(',')
			}
			writeJSONB(buf, e)
		}
		buf.WriteByte(']')
	default:
		b, _ := json.Marshal(x)
		buf.Write(b)
	}
}

// reordered is d with every object of its JSON in the key order order gives, nothing else changed.
func reordered(t testing.TB, d model.Dashboard, write func(*bytes.Buffer, any)) model.Dashboard {
	raw, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	var v any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&v); err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	write(&buf, v)
	var out model.Dashboard
	if err := json.Unmarshal(buf.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func viaJSONB(d model.Dashboard) model.Dashboard { return reordered(nilT{}, d, writeJSONB) }

// nilT lets the memStore's read, which has no *testing.T, use reordered; a failure panics, which fails the test.
type nilT struct{ testing.TB }

func (nilT) Fatal(args ...any) { panic(args) }

// sortedKeys is d with every object's keys sorted, the way a patch (read as maps and written again) gives it.
func sortedKeys(t testing.TB, d model.Dashboard) model.Dashboard {
	return reordered(t, d, func(buf *bytes.Buffer, v any) {
		b, _ := json.Marshal(v)
		buf.Write(b)
	})
}

// importedAndLocked is a dashboard as an import of a file with editable: false leaves it: options, ext and source.raw
// hold objects whose keys are neither sorted nor in jsonb's order, and a number past float64's digits.
func importedAndLocked() model.Dashboard {
	d := doc("web")
	p := d.Spec.Panels["req-rate"]
	p.Options = json.RawMessage(`{"legend":{"calcs":[],"placement":"bottom","showLegend":true,"displayMode":"list"},"tooltip":{"sort":"none","mode":"single"}}`)
	p.Ext = map[string]json.RawMessage{"grafana": json.RawMessage(`{"zeta":1,"alpha":{"yy":2,"x":3},"big":12345678901234567890,"ratio":0.1000000000000000055}`)}
	d.Spec.Panels["req-rate"] = p
	d.Spec.Ext = map[string]json.RawMessage{model.ExtEditable: json.RawMessage("false"), "links": json.RawMessage(`{"b":1,"aa":2}`)}
	d.Source = &model.Source{Kind: "grafana-v1", Raw: json.RawMessage(`{"title":"Web","editable":false,"panels":[{"id":1,"type":"stat","options":{"reduceOptions":{"values":false,"calcs":["lastNotNull"]},"colorMode":"value"}}]}`)}
	return d
}

func (hs *harness) lockedImport() (string, int) {
	hs.t.Helper()
	hs.store.jsonb = true
	created := hs.create(writer, importedAndLocked(), "shared")
	got := hs.get(writer, created.Dashboard.Metadata.ID)
	if !got.Dashboard.Locked() {
		hs.t.Fatalf("not locked: %+v", got.Dashboard.Spec.Ext)
	}
	return got.Dashboard.Metadata.ID, got.Dashboard.Metadata.Version
}

// An import that is locked and holds options, ext and source.raw is unlocked from the screen's two ways though the
// stored row's keys are in jsonb's order and the save's in another: the save by PUT (keys sorted, as a client may write
// them) and the patch (which reads the document as maps and writes it sorted).
func TestALockedImportWithObjectsInItsOptionsExtAndSourceIsUnlockedByPutAndByPatch(t *testing.T) {
	for _, way := range []string{"put", "patch"} {
		t.Run(way, func(t *testing.T) {
			hs := newHarness(t)
			id, v := hs.lockedImport()
			if way == "put" {
				stored := hs.get(writer, id).Dashboard
				if bytes.Equal(mustJSON(t, stored), mustJSON(t, sortedKeys(t, stored))) {
					t.Fatal("the test's stored row has its keys sorted already: it shows nothing")
				}
				d := sortedKeys(t, stored)
				d.Spec.Ext[model.ExtEditable] = json.RawMessage("true")
				if rec, got := hs.put(writer, d, "shared"); rec.Code != http.StatusOK || got.Dashboard.Locked() {
					t.Fatalf("unlock by put = %d %s", rec.Code, rec.Body.String())
				}
				return
			}
			ops := operations(t, `[{"op":"replace","path":"/spec/ext/editable","value":true}]`)
			if rec, got := hs.patchDoc(writer, id, map[string]any{"version": v, "operations": ops}); rec.Code != http.StatusOK || got.Dashboard.Locked() {
				t.Fatalf("unlock by patch = %d %s", rec.Code, rec.Body.String())
			}
		})
	}
}

// What is compared is the document, not its bytes: a change of one value in options, ext or source.raw, or of one digit
// of a number past float64's, with the unlock is still refused.
func TestAnUnlockThatAlsoChangesAValueInTheObjectsOrADigitIsStillRefused(t *testing.T) {
	for name, edit := range map[string][2]string{
		"options": {`"placement":"bottom"`, `"placement":"right"`},
		"ext":     {`"zeta":1`, `"zeta":2`},
		"digit":   {`12345678901234567890`, `12345678901234567891`},
		"decimal": {`0.1000000000000000055`, `0.1000000000000000056`},
		"source":  {`"colorMode":"value"`, `"colorMode":"none"`},
	} {
		t.Run(name, func(t *testing.T) {
			hs := newHarness(t)
			id, _ := hs.lockedImport()
			stored := hs.get(writer, id).Dashboard
			raw := strings.Replace(string(mustJSON(t, sortedKeys(t, stored))), edit[0], edit[1], 1)
			if raw == string(mustJSON(t, sortedKeys(t, stored))) {
				t.Fatalf("%q is not in the document", edit[0])
			}
			var d model.Dashboard
			if err := json.Unmarshal([]byte(raw), &d); err != nil {
				t.Fatal(err)
			}
			d.Spec.Ext[model.ExtEditable] = json.RawMessage("true")
			if rec, _ := hs.put(writer, d, "shared"); rec.Code != http.StatusConflict {
				t.Fatalf("unlock with a changed %s = %d %s", name, rec.Code, rec.Body.String())
			}
		})
	}
}

func mustJSON(t testing.TB, d model.Dashboard) []byte {
	b, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
