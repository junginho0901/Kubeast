package api

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A library panel or variable takes a dashboard's edit_access: an "owner" one is changed and deleted by its owner and by
// its cluster's holders of resource.dashboard.manage alone, whoever else writes dashboards.

type libraryKind struct {
	name, path string
	body       func() map[string]any
}

var libraryKinds = []libraryKind{
	{"panel", "/library-panels", func() map[string]any {
		return map[string]any{"name": "cpu", "cluster": "c1", "visibility": "shared", "panel": libPanel("up")}
	}},
	{"variable", "/library-variables", func() map[string]any {
		return map[string]any{"name": "job", "cluster": "c1", "visibility": "shared", "variable": queryVariable("up")}
	}},
}

type libraryAnswered struct {
	ID         string `json:"id"`
	EditAccess string `json:"edit_access"`
	CanEdit    bool   `json:"can_edit"`
	Version    int    `json:"version"`
}

func (hs *harness) libraryItem(kind libraryKind, access string) libraryAnswered {
	hs.t.Helper()
	body := kind.body()
	if access != "" {
		body["edit_access"] = access
	}
	rec := hs.do(writer, http.MethodPost, kind.path, body)
	var out libraryAnswered
	if rec.Code != http.StatusCreated || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
		hs.t.Fatalf("create the library %s = %d %s", kind.name, rec.Code, rec.Body.String())
	}
	hs.rows.take()
	return out
}

func (hs *harness) libraryRead(who auth.TokenPayload, kind libraryKind, id string) libraryAnswered {
	hs.t.Helper()
	rec := hs.do(who, http.MethodGet, kind.path+"/"+id, nil)
	var out libraryAnswered
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
		hs.t.Fatalf("read the library %s = %d %s", kind.name, rec.Code, rec.Body.String())
	}
	return out
}

func TestViewOnlyLibraryEveryWriteRoute(t *testing.T) {
	for _, kind := range libraryKinds {
		for _, method := range []string{http.MethodPut, http.MethodDelete} {
			for _, who := range viewOnlyPeople {
				for _, access := range []string{store.EditInherit, store.EditOwner} {
					t.Run(kind.name+"/"+method+"/"+who.name+"/"+access, func(t *testing.T) {
						hs := newHarness(t)
						item := hs.libraryItem(kind, access)
						var body any
						ok := http.StatusNoContent
						if method == http.MethodPut {
							b := kind.body()
							b["version"] = 1
							body, ok = b, http.StatusOK
						}
						rec := hs.do(who.who, method, kind.path+"/"+item.ID, body)
						want := who.inherit
						if access == store.EditOwner {
							want = who.owner
						}
						if want == "" {
							if rec.Code != ok {
								t.Fatalf("= %d %s, want %d", rec.Code, rec.Body.String(), ok)
							}
							return
						}
						var got struct{ Code string }
						_ = json.Unmarshal(rec.Body.Bytes(), &got)
						if rec.Code != http.StatusForbidden || (got.Code == errViewOnly) != (want == errViewOnly) {
							t.Fatalf("= %d %s, want 403 %s", rec.Code, rec.Body.String(), want)
						}
						if row := one(t, hs.rows.take()); row.Error != want {
							t.Errorf("the row = %s, want %s", row.Error, want)
						}
					})
				}
			}
		}
	}
}

func TestViewOnlyLibraryWhoSetsItAndWhatKeepsIt(t *testing.T) {
	for _, kind := range libraryKinds {
		t.Run(kind.name, func(t *testing.T) {
			hs := newHarness(t)
			item := hs.libraryItem(kind, "")
			if item.EditAccess != store.EditInherit || !item.CanEdit {
				t.Fatalf("a new one = %q can_edit %v", item.EditAccess, item.CanEdit)
			}
			put := func(who auth.TokenPayload, version int, access string) int {
				b := kind.body()
				b["version"] = version
				if access != "" {
					b["edit_access"] = access
				}
				return hs.do(who, http.MethodPut, kind.path+"/"+item.ID, b).Code
			}
			if code := put(otherWriter, 1, store.EditOwner); code != http.StatusForbidden {
				t.Fatalf("another closes it = %d", code)
			}
			if code := put(otherWriter, 1, store.EditInherit); code != http.StatusOK {
				t.Fatalf("the same value is no change = %d", code)
			}
			hs.rows.take()
			if code := put(writer, 2, store.EditOwner); code != http.StatusOK {
				t.Fatalf("the owner closes it = %d", code)
			}
			if row := one(t, hs.rows.take()); field(t, row.Before, "edit_access") != store.EditInherit || field(t, row.After, "edit_access") != store.EditOwner {
				t.Fatalf("the row = %s -> %s", row.Before, row.After)
			}
			if code := put(writer, 3, ""); code != http.StatusOK {
				t.Fatalf("a save without edit_access = %d", code)
			}
			if got := hs.libraryRead(otherWriter, kind, item.ID); got.EditAccess != store.EditOwner || got.CanEdit {
				t.Fatalf("to another = %q can_edit %v", got.EditAccess, got.CanEdit)
			}
			if got := hs.libraryRead(admin, kind, item.ID); !got.CanEdit {
				t.Fatal("an administrator may not edit it")
			}
			if code := put(writer, 4, "anyone"); code != http.StatusBadRequest {
				t.Fatalf("a value that is neither = %d", code)
			}
			rec := hs.do(otherWriter, http.MethodGet, kind.path, nil)
			var list struct{ Items []libraryAnswered }
			if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &list) != nil || len(list.Items) != 1 ||
				list.Items[0].EditAccess != store.EditOwner || list.Items[0].CanEdit {
				t.Fatalf("the list = %d %s", rec.Code, rec.Body.String())
			}
		})
	}
}

// Another writer's request to a closed item is refused as view only before its body is looked at: a body that would be a
// 400 answers 403.
func TestViewOnlyLibraryRefusesBeforeTheBodyIsRead(t *testing.T) {
	for _, kind := range libraryKinds {
		for _, method := range []string{http.MethodPut, http.MethodDelete} {
			t.Run(kind.name+"/"+method, func(t *testing.T) {
				hs := newHarness(t)
				item := hs.libraryItem(kind, store.EditOwner)
				body := map[string]any{"nothing": "of this"}
				rec := hs.do(otherWriter, method, kind.path+"/"+item.ID, body)
				var got struct{ Code string }
				_ = json.Unmarshal(rec.Body.Bytes(), &got)
				if rec.Code != http.StatusForbidden || got.Code != errViewOnly {
					t.Fatalf("= %d %s, want 403 %s", rec.Code, rec.Body.String(), errViewOnly)
				}
			})
		}
	}
}

// panelsClosedFirst and variablesClosedFirst turn "view only" on after the request has read the row and before its write
// holds it.
type panelsClosedFirst struct {
	store.LibraryStore
	close func()
}

func (s panelsClosedFirst) LibraryUpdate(ctx context.Context, id string, asked int, p store.LibraryPanel, check store.Check) (store.LibraryPanel, error) {
	s.close()
	return s.LibraryStore.LibraryUpdate(ctx, id, asked, p, check)
}

func (s panelsClosedFirst) LibraryDelete(ctx context.Context, id string, check store.Check) error {
	s.close()
	return s.LibraryStore.LibraryDelete(ctx, id, check)
}

type variablesClosedFirst struct {
	store.LibraryVariableStore
	close func()
}

func (s variablesClosedFirst) LibraryVariableUpdate(ctx context.Context, id string, asked int, v store.LibraryVariable, check store.Check) (store.LibraryVariable, error) {
	s.close()
	return s.LibraryVariableStore.LibraryVariableUpdate(ctx, id, asked, v, check)
}

func (s variablesClosedFirst) LibraryVariableDelete(ctx context.Context, id string, check store.Check) error {
	s.close()
	return s.LibraryVariableStore.LibraryVariableDelete(ctx, id, check)
}

// "view only" turned on between the read and the write: the held row decides, for both kinds and both writes.
func TestViewOnlyALibraryItemClosedBetweenTheReadAndTheWrite(t *testing.T) {
	for _, kind := range libraryKinds {
		for _, method := range []string{http.MethodPut, http.MethodDelete} {
			t.Run(kind.name+"/"+method, func(t *testing.T) {
				hs := newHarness(t)
				item := hs.libraryItem(kind, "")
				panels, variables := hs.api.Library, hs.api.LibraryVariables
				ctx := context.Background()
				closeIt := func() {
					var err error
					if kind.name == "panel" {
						var p store.LibraryPanel
						if p, err = panels.LibraryGet(ctx, item.ID); err == nil {
							p.EditAccess = store.EditOwner
							_, err = panels.LibraryUpdate(ctx, item.ID, p.Version, p, nil)
						}
					} else {
						var v store.LibraryVariable
						if v, err = variables.LibraryVariableGet(ctx, item.ID); err == nil {
							v.EditAccess = store.EditOwner
							_, err = variables.LibraryVariableUpdate(ctx, item.ID, v.Version, v, nil)
						}
					}
					if err != nil {
						t.Error(err)
					}
				}
				hs.api.Library = panelsClosedFirst{panels, closeIt}
				hs.api.LibraryVariables = variablesClosedFirst{variables, closeIt}
				var body any
				if method == http.MethodPut {
					b := kind.body()
					b["version"] = 1
					body = b
				}
				rec := hs.do(otherWriter, method, kind.path+"/"+item.ID, body)
				var got struct{ Code string }
				_ = json.Unmarshal(rec.Body.Bytes(), &got)
				if rec.Code != http.StatusForbidden || got.Code != errViewOnly {
					t.Fatalf("= %d %s, want 403 %s", rec.Code, rec.Body.String(), errViewOnly)
				}
			})
		}
	}
}
