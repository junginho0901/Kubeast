package api

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The change of owner of a shared library panel or variable: its owner and its cluster's administrators alone, a
// shared one alone, and the name numbered where the new owner has it.
func TestALibraryItemIsGivenAnotherOwner(t *testing.T) {
	for _, kind := range libraryKinds {
		newHarnessFor := func(t *testing.T) *harness {
			return newHarnessWith(t, func(hs *harness, a *API) { m := a.Admin.(*memAdmin); m.lib, m.vars = hs.lib, hs.vars })
		}
		give := func(hs *harness, who auth.TokenPayload, id, to string) (int, transferAnswer) {
			rec := hs.do(who, http.MethodPut, kind.path+"/"+id+"/owner", map[string]any{"owner_user_id": to})
			var out transferAnswer
			_ = json.Unmarshal(rec.Body.Bytes(), &out)
			return rec.Code, out
		}
		t.Run(kind.name+"/who", func(t *testing.T) {
			for _, c := range []struct {
				who  auth.TokenPayload
				want int
			}{{writer, 200}, {clusterAdmin, 200}, {admin, 200}, {otherWriter, 403}, {reader, 403}, {elsewhere, 404}} {
				hs := newHarnessFor(t)
				item := hs.libraryItem(kind, "")
				var read struct {
					CanTransfer bool `json:"can_transfer"`
				}
				got := hs.do(c.who, http.MethodGet, kind.path+"/"+item.ID, nil)
				_ = json.Unmarshal(got.Body.Bytes(), &read)
				if read.CanTransfer != (c.want == 200) {
					t.Errorf("%s: can_transfer = %v", c.who.UserID, read.CanTransfer)
				}
				if code, _ := give(hs, c.who, item.ID, noTeam.UserID); code != c.want {
					t.Errorf("%s: transfer = %d, want %d", c.who.UserID, code, c.want)
				}
			}
		})
		t.Run(kind.name+"/name and body", func(t *testing.T) {
			hs := newHarnessFor(t)
			item := hs.libraryItem(kind, "")
			for _, to := range []string{"", writer.UserID, "nobody"} {
				if code, _ := give(hs, writer, item.ID, to); code != http.StatusBadRequest {
					t.Errorf("to %q = %d", to, code)
				}
			}
			body := kind.body()
			if rec := hs.do(otherWriter, http.MethodPost, kind.path, body); rec.Code != http.StatusCreated {
				t.Fatalf("the new owner's = %d %s", rec.Code, rec.Body.String())
			}
			name, second := body["name"].(string), "-2"
			if kind.name == "variable" {
				second = "_2"
			}
			code, out := give(hs, writer, item.ID, otherWriter.UserID)
			if code != http.StatusOK || out.Name != name+second || out.RenamedFrom != name {
				t.Errorf("transfer onto a taken name = %d %+v", code, out)
			}
		})
		// the body is read after who may ask: a refused caller learns nothing from a body the route does not take
		t.Run(kind.name+"/refused before the body", func(t *testing.T) {
			hs := newHarnessFor(t)
			shared := hs.libraryItem(kind, "")
			body := kind.body()
			body["visibility"], body["name"] = "private", "kept_to_myself"
			rec := hs.do(writer, http.MethodPost, kind.path, body)
			var private libraryAnswered
			_ = json.Unmarshal(rec.Body.Bytes(), &private)
			stray := map[string]any{"nothing_reads_this": true}
			for _, c := range []struct {
				who  auth.TokenPayload
				id   string
				want int
			}{{otherWriter, shared.ID, 403}, {reader, shared.ID, 403}, {elsewhere, shared.ID, 404}, {otherWriter, private.ID, 404}, {clusterAdmin, private.ID, 404}} {
				if got := hs.do(c.who, http.MethodPut, kind.path+"/"+c.id+"/owner", stray).Code; got != c.want {
					t.Errorf("%s on %s = %d, want %d", c.who.UserID, c.id, got, c.want)
				}
			}
		})
		t.Run(kind.name+"/private", func(t *testing.T) {
			hs := newHarnessFor(t)
			body := kind.body()
			body["visibility"] = "private"
			rec := hs.do(writer, http.MethodPost, kind.path, body)
			var item libraryAnswered
			_ = json.Unmarshal(rec.Body.Bytes(), &item)
			if code, _ := give(hs, writer, item.ID, noTeam.UserID); code != http.StatusBadRequest {
				t.Errorf("the owner's private one = %d", code)
			}
			if code, _ := give(hs, clusterAdmin, item.ID, noTeam.UserID); code != http.StatusNotFound {
				t.Errorf("another's private one = %d", code)
			}
		})
	}
}

func TestANumberedNameStaysOneASaveTakes(t *testing.T) {
	long := strings.Repeat("a", 64)
	got := numberedName(long, 2, true)
	if !regexp.MustCompile(model.VariableNamePattern).MatchString(got) || !strings.HasSuffix(got, "_2") {
		t.Errorf("a variable of 64 characters numbered = %q (%d)", got, len(got))
	}
	if got := numberedName(strings.Repeat("a", maxTitle), 12, false); len(got) != maxTitle || !strings.HasSuffix(got, "-12") {
		t.Errorf("a panel's longest name numbered = %q (%d)", got, len(got))
	}
}
