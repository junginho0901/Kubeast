package api

import (
	"context"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// savedFirst makes another save of the panel land after the request has read the row and before its write holds it.
type savedFirst struct {
	store.LibraryStore
	save func()
}

func (s *savedFirst) LibraryUpdate(ctx context.Context, id string, asked int, p store.LibraryPanel, check store.Check) (store.LibraryPanel, error) {
	if save := s.save; save != nil {
		s.save = nil
		save()
	}
	return s.LibraryStore.LibraryUpdate(ctx, id, asked, p, check)
}

// A writer who is not the owner cannot change a library panel's uid by asking for the version another save is about to
// make: the uid is compared with the row the write holds, not with the request's.
func TestALibraryPanelsUIDIsComparedWithTheRowTheWriteHolds(t *testing.T) {
	hs := newHarness(t)
	lib := hs.createLibrary(writer, "cpu", "shared", libPanel("up"))
	wrap := &savedFirst{LibraryStore: hs.api.Library}
	hs.api.Library = wrap
	wrap.save = func() {
		p, err := wrap.LibraryStore.LibraryGet(context.Background(), lib.ID)
		if err == nil {
			_, err = wrap.LibraryStore.LibraryUpdate(context.Background(), lib.ID, p.Version, p, nil)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	rec := hs.do(otherWriter, http.MethodPut, "/library-panels/"+lib.ID, map[string]any{"name": "cpu", "uid": "taken-over", "cluster": "c1", "visibility": "shared", "panel": libPanel("up"), "version": 2})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if p, _ := wrap.LibraryStore.LibraryGet(context.Background(), lib.ID); p.UID == "taken-over" {
		t.Fatalf("uid changed: %+v", p.UID)
	}
}

// staleLibrary answers the read of a write with the row as it was before another save.
type staleLibrary struct {
	store.LibraryStore
	stale *store.LibraryPanel
}

func (s *staleLibrary) LibraryGet(ctx context.Context, id string) (store.LibraryPanel, error) {
	if s.stale != nil && s.stale.ID == id {
		return *s.stale, nil
	}
	return s.LibraryStore.LibraryGet(ctx, id)
}

// Its owner made a shared panel private after another writer's request had read it: that writer's write is answered as
// for a panel that is not there.
func TestALibraryPanelMadePrivateSinceItWasReadIsAsNoneToAnother(t *testing.T) {
	hs := newHarness(t)
	wrap := &staleLibrary{LibraryStore: hs.api.Library}
	hs.api.Library = wrap
	made := hs.createLibrary(writer, "job", "shared", libPanel("up"))
	read, _ := wrap.LibraryStore.LibraryGet(context.Background(), made.ID)
	body := map[string]any{"name": "job", "cluster": "c1", "visibility": "private", "panel": libPanel("up"), "version": 1}
	if rec := hs.do(writer, http.MethodPut, "/library-panels/"+made.ID, body); rec.Code != http.StatusOK {
		t.Fatalf("made private = %d %s", rec.Code, rec.Body.String())
	}
	wrap.stale = &read
	absent := hs.do(otherWriter, http.MethodGet, "/library-panels/00000000-0000-4000-8000-00000000ffff", nil)
	body["visibility"], body["version"] = "shared", 2
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		var sent any = body
		if method == http.MethodDelete {
			sent = nil
		}
		rec := hs.do(otherWriter, method, "/library-panels/"+made.ID, sent)
		if rec.Code != http.StatusNotFound || rec.Body.String() != absent.Body.String() {
			t.Errorf("%s = %d %s", method, rec.Code, rec.Body.String())
		}
	}
}
